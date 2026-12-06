// Make the Windows native binaries self-sufficient: audit the DLL imports of
// postgrest.exe, gotrue.exe and the Postgres build with a pure-Node PE reader,
// copy the DLLs they need next to them, add the app-local VC++ runtime
// (ADR-21), and prune the Postgres bin DLLs nothing imports.
//
//   node scripts/win-dll-closure.mjs <local-stack/bin>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// DLLs Windows itself provides. Anything else an import names must ship in the
// stack. Matching is case-insensitive; api-ms-win-* and ext-ms-* are API sets.
const SYSTEM_DLLS = new Set([
  'kernel32.dll', 'kernelbase.dll', 'user32.dll', 'advapi32.dll', 'ws2_32.dll', 'wsock32.dll',
  'shell32.dll', 'ole32.dll', 'oleaut32.dll', 'secur32.dll', 'crypt32.dll', 'bcrypt.dll',
  'ncrypt.dll', 'ntdll.dll', 'msvcrt.dll', 'ucrtbase.dll', 'wldap32.dll', 'iphlpapi.dll',
  'psapi.dll', 'dbghelp.dll', 'rpcrt4.dll', 'shlwapi.dll', 'userenv.dll', 'normaliz.dll',
  'gdi32.dll', 'comdlg32.dll', 'comctl32.dll', 'winmm.dll', 'version.dll', 'imm32.dll',
  'setupapi.dll', 'netapi32.dll', 'mswsock.dll', 'dnsapi.dll', 'wintrust.dll', 'sspicli.dll',
  'authz.dll', 'cfgmgr32.dll', 'powrprof.dll', 'uxtheme.dll', 'dwmapi.dll', 'msimg32.dll',
  'shcore.dll', 'cabinet.dll', 'wevtapi.dll', 'pdh.dll',
]);
const isSystem = (name) => SYSTEM_DLLS.has(name) || /^(api-ms-win-|ext-ms-)/.test(name);
// The VC++ runtime ships app-local, copied from System32.
// Language runtimes behind the optional PL modules (pltcl, plpython3, plperl and
// their transforms). We deliberately do not ship them; a pg/lib module whose
// only unresolved imports are these simply cannot load, like any Postgres
// installed without that runtime.
const OPTIONAL_RUNTIMES = [/^tcl\d+t?\.dll$/i, /^python3\d*\.dll$/i, /^perl5\d+\.dll$/i];
const VC_RUNTIME = new Set(['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']);

/**
 * Names of the DLLs a PE32+ file imports, including delay-load imports.
 * @param {Buffer} buf File contents.
 * @returns {string[]} Imported DLL names as written in the file.
 * @throws {Error} If the file is not a well-formed PE32+ image.
 */
export function readImports(buf) {
  const bad = (why) => new Error(`not a valid PE32+ file: ${why}`);
  const need = (off, len, what) => {
    if (off < 0 || off + len > buf.length) throw bad(`${what} is outside the file`);
  };
  need(0, 0x40, 'DOS header');
  if (buf.readUInt16LE(0) !== 0x5a4d) throw bad('missing MZ signature');
  const pe = buf.readUInt32LE(0x3c);
  need(pe, 24, 'PE header');
  if (buf.readUInt32LE(pe) !== 0x4550) throw bad('missing PE signature');
  const nSections = buf.readUInt16LE(pe + 6);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  need(opt, optSize, 'optional header');
  if (optSize < 112 || buf.readUInt16LE(opt) !== 0x20b) throw bad('not PE32+ (magic is not 0x20b)');
  const nDirs = buf.readUInt32LE(opt + 108);
  const dir = (i) => (i < nDirs && 112 + i * 8 + 8 <= optSize
    ? { rva: buf.readUInt32LE(opt + 112 + i * 8), size: buf.readUInt32LE(opt + 116 + i * 8) }
    : { rva: 0, size: 0 });
  const secs = opt + optSize;
  need(secs, nSections * 40, 'section table');
  const sections = [];
  for (let i = 0; i < nSections; i++) {
    const o = secs + i * 40;
    sections.push({
      va: buf.readUInt32LE(o + 12),
      size: Math.max(buf.readUInt32LE(o + 8), buf.readUInt32LE(o + 16)),
      raw: buf.readUInt32LE(o + 20),
    });
  }
  const off = (rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + x.size);
    if (!s) throw bad(`RVA 0x${rva.toString(16)} maps to no section`);
    return s.raw + (rva - s.va);
  };
  const names = [];
  // Import descriptors are 20 bytes with Name at +12; delay-load descriptors
  // are 32 bytes with DllNameRVA at +4. Both end with an all-zero entry.
  const walk = (d, stride, nameAt) => {
    if (!d.rva) return;
    for (let o = off(d.rva); ; o += stride) {
      need(o, stride, 'import descriptor');
      const nameRva = buf.readUInt32LE(o + nameAt);
      if (nameRva === 0) break;
      const start = off(nameRva);
      need(start, 1, 'DLL name');
      const end = buf.indexOf(0, start);
      if (end < 0) throw bad('unterminated DLL name');
      names.push(buf.toString('latin1', start, end));
    }
  };
  walk(dir(1), 20, 12);
  walk(dir(13), 32, 4);
  return names;
}

const lower = (s) => s.toLowerCase();

/**
 * @param {string} bin Native bin directory (contains postgrest.exe, pg/).
 * @param {{systemRoot?: string, log?: (s: string) => void}} [opts]
 * @returns {{copied: string[], pruned: string[], closure: string[]}}
 * @throws {Error} If an import is neither in the stack nor a Windows DLL.
 */
export function closeStack(bin, { systemRoot = process.env.SystemRoot || 'C:\\Windows', log = () => {} } = {}) {
  const pgBin = path.join(bin, 'pg', 'bin');
  const pgLib = path.join(bin, 'pg', 'lib');
  const list = (d) => (fs.existsSync(d) ? fs.readdirSync(d) : []);
  const dlls = (d) => list(d).filter((f) => lower(f).endsWith('.dll'));
  const postgrest = path.join(bin, 'postgrest.exe');
  if (!fs.existsSync(postgrest)) throw new Error(`${postgrest} is missing`);
  if (!fs.existsSync(path.join(pgBin, 'postgres.exe'))) throw new Error(`${pgBin}/postgres.exe is missing`);
  const exes = [postgrest, path.join(bin, 'gotrue.exe'),
    ...['postgres', 'initdb', 'pg_ctl'].map((n) => path.join(pgBin, `${n}.exe`))].filter((p) => fs.existsSync(p));

  // Where a dependency may live: beside the importer, then pg/bin, then pg/lib.
  const find = (name, from) => {
    for (const d of [path.dirname(from), pgBin, pgLib]) {
      const f = list(d).find((x) => lower(x) === name);
      if (f) return path.join(d, f);
    }
    return null;
  };

  const closure = new Set();
  const missing = new Map();
  const unloadable = new Map();
  const needsVc = new Set();
  const queue = [...exes, ...dlls(pgLib).map((f) => path.join(pgLib, f))];
  const seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const name of readImports(fs.readFileSync(file)).map(lower)) {
      if (isSystem(name)) continue;
      if (VC_RUNTIME.has(name)) { needsVc.add(name); continue; }
      const hit = find(name, file);
      if (hit) { closure.add(hit); queue.push(hit); continue; }
      // Any other gap, in any module, is a broken stack.
      const optional = path.dirname(file) === pgLib && OPTIONAL_RUNTIMES.some((re) => re.test(name));
      const into = optional ? unloadable : missing;
      into.set(name, [...(into.get(name) ?? []), path.basename(file)]);
    }
  }
  if (missing.size) {
    throw new Error('unresolved DLL imports:\n' + [...missing]
      .map(([n, by]) => `  ${n} (imported by ${[...new Set(by)].join(', ')})`).join('\n'));
  }

  const copied = [];
  const copy = (src, dir) => {
    const dest = path.join(dir, path.basename(src));
    if (!fs.existsSync(dest)) { fs.copyFileSync(src, dest); copied.push(path.relative(bin, dest).replace(/\\/g, '/')); }
  };
  // PostgREST loads libpq from its own directory: give it the libpq closure.
  const libpqDeps = new Set();
  const addDeps = (file) => {
    for (const name of readImports(fs.readFileSync(file)).map(lower)) {
      if (isSystem(name) || VC_RUNTIME.has(name)) continue;
      const hit = find(name, file);
      if (hit && !libpqDeps.has(hit)) { libpqDeps.add(hit); addDeps(hit); }
    }
  };
  if (readImports(fs.readFileSync(postgrest)).map(lower).includes('libpq.dll')) {
    const libpq = find('libpq.dll', postgrest);
    libpqDeps.add(libpq);
    addDeps(libpq);
  }
  for (const f of libpqDeps) if (path.dirname(f) !== bin) copy(f, bin);
  for (const name of needsVc) {
    const sys32 = path.join(systemRoot, 'System32');
    // Case-insensitive, like the closure's own name resolution (case-sensitive file systems).
    const file = list(sys32).find((f) => lower(f) === name);
    if (!file) throw new Error(`${name} is imported but missing from ${sys32}`);
    const src = path.join(sys32, file);
    copy(src, pgBin);
    copy(src, bin);
  }

  // Prune pg/bin DLLs nothing in the closure needs. pg/lib is never pruned:
  // Postgres loads its extension and encoding modules dynamically.
  const keep = new Set([...closure].map((p) => lower(path.basename(p))));
  const pruned = [];
  for (const f of dlls(pgBin)) {
    if (keep.has(lower(f)) || VC_RUNTIME.has(lower(f))) continue;
    fs.rmSync(path.join(pgBin, f));
    pruned.push(`pg/bin/${f}`);
  }
  log(`copied: ${copied.join(', ') || '(none)'}`);
  for (const [n, by] of unloadable) log(`unloadable pg/lib modules (need ${n}): ${[...new Set(by)].join(', ')}`);
  log(`pruned: ${pruned.join(', ') || '(none)'}`);
  const rel = (p) => path.relative(bin, p).replace(/\\/g, '/');
  return { copied, pruned, closure: [...closure].map(rel).sort() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bin = process.argv[2];
  if (!bin) {
    console.error('usage: node win-dll-closure.mjs <local-stack/bin>');
    process.exit(2);
  }
  try {
    const r = closeStack(bin, { log: (s) => console.log(s) });
    console.log(`closure: ${r.closure.join(', ')}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
