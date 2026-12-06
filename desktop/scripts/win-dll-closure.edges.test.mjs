// Edge cases for win-dll-closure.mjs. Synthetic cases build PE images in
// memory. The native cases run only when PANDIAN_NATIVE_BIN points at a fetched
// Windows local-stack/bin and always work on a COPY of it in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeStack, readImports } from './win-dll-closure.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'win-dll-closure.mjs');

/**
 * A minimal PE image with one section at RVA 0x1000 / file offset 0x200 that
 * holds the import and delay-load descriptors followed by the names.
 * `pe32` writes a 32-bit optional header; `importRva` overrides the import
 * directory RVA; `truncateTo` cuts the file.
 */
function buildPe({ imports = [], delay = [], pe32 = false, importRva, terminate = true } = {}) {
  const idata = Buffer.alloc(0x400);
  const importTable = (imports.length + 1) * 20;
  const delayTable = (delay.length + 1) * 32;
  let cursor = importTable + delayTable;
  const putName = (n) => { const at = cursor; idata.write(n + '\0', at, 'latin1'); cursor += n.length + 1; return at; };
  imports.forEach((n, i) => idata.writeUInt32LE(0x1000 + putName(n), i * 20 + 12));
  delay.forEach((n, i) => idata.writeUInt32LE(0x1000 + putName(n), importTable + i * 32 + 4));
  if (!terminate) {
    // Every slot of the section looks like a descriptor naming the first DLL.
    const first = idata.readUInt32LE(12);
    for (let o = 0; o + 20 <= importTable + delayTable; o += 20) idata.writeUInt32LE(first, o + 12);
  }
  // PE32: 96-byte fixed part, directories at +96. PE32+: 112, directories at +112.
  const fixed = pe32 ? 96 : 112;
  const optSize = fixed + 16 * 8;
  const head = Buffer.alloc(0x200);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(0x80, 0x3c);
  head.write('PE\0\0', 0x80, 'latin1');
  head.writeUInt16LE(pe32 ? 0x14c : 0x8664, 0x84);
  head.writeUInt16LE(1, 0x86);
  head.writeUInt16LE(optSize, 0x94);
  const opt = 0x98;
  head.writeUInt16LE(pe32 ? 0x10b : 0x20b, opt);
  head.writeUInt32LE(16, opt + fixed - 4);
  if (imports.length || importRva !== undefined) {
    head.writeUInt32LE(importRva ?? 0x1000, opt + fixed + 8);
    head.writeUInt32LE(importTable, opt + fixed + 12);
  }
  if (delay.length) {
    head.writeUInt32LE(0x1000 + importTable, opt + fixed + 13 * 8);
    head.writeUInt32LE(delayTable, opt + fixed + 13 * 8 + 4);
  }
  const sec = opt + optSize;
  head.write('.idata', sec, 'latin1');
  head.writeUInt32LE(0x400, sec + 8);
  head.writeUInt32LE(0x1000, sec + 12);
  head.writeUInt32LE(0x400, sec + 16);
  head.writeUInt32LE(0x200, sec + 20);
  return Buffer.concat([head, idata]);
}

const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'win-dll-closure-edges-')); roots.push(d); return d; };
const put = (p, opts) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buildPe(opts)); };

/** A tiny stack: postgrest -> libpq -> libdep, postgres.exe, an empty System32. */
function synthetic(extra = () => {}) {
  const root = tmp();
  const bin = path.join(root, 'bin');
  const systemRoot = path.join(root, 'Windows');
  fs.mkdirSync(path.join(systemRoot, 'System32'), { recursive: true });
  put(path.join(bin, 'postgrest.exe'), { imports: ['KERNEL32.dll', 'LIBPQ.dll'] });
  put(path.join(bin, 'pg', 'bin', 'postgres.exe'), { imports: ['kernel32.dll'] });
  put(path.join(bin, 'pg', 'bin', 'libpq.dll'), { imports: ['kernel32.dll', 'libdep.dll'] });
  put(path.join(bin, 'pg', 'bin', 'libdep.dll'), { imports: ['kernel32.dll'] });
  put(path.join(bin, 'pg', 'bin', 'unused.dll'), { imports: ['kernel32.dll'] });
  fs.mkdirSync(path.join(bin, 'pg', 'lib'), { recursive: true });
  extra(bin, systemRoot);
  return { bin, systemRoot };
}

// Run the CLI as fetch/stage do. It inherits the real SystemRoot: Node itself
// aborts at startup (CSPRNG) under a fake one, so the CLI has no System32
// seam; synthetic stacks import no VC runtime and never consult it.
const cli = (bin) => spawnSync(process.execPath, [SCRIPT, bin], { encoding: 'utf8', timeout: 60_000 });
const show = (r) => `status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`;

// ---- PE reader ---------------------------------------------------------------

test('a PE32 (32-bit) image is rejected with a clear error, not misread', () => {
  const pe32 = buildPe({ pe32: true, imports: ['kernel32.dll', 'libpq.dll'] });
  assert.throws(() => readImports(pe32), /not a valid PE32\+ file: not PE32\+/);
});

test('a 32-bit DLL in the stack fails the closure instead of being skipped', () => {
  const { bin, systemRoot } = synthetic((b) => fs.writeFileSync(path.join(b, 'pg', 'bin', 'libdep.dll'), buildPe({ pe32: true })));
  assert.throws(() => closeStack(bin, { systemRoot }), /not PE32\+/);
});

test('an import directory RVA outside every section is a clear error', () => {
  const pe = buildPe({ imports: ['a.dll'], importRva: 0x9000 });
  assert.throws(() => readImports(pe), /RVA 0x9000 maps to no section/);
});

test('a DLL name RVA outside every section is a clear error', () => {
  const pe = buildPe({ imports: ['a.dll'] });
  pe.writeUInt32LE(0x7fff0000, 0x200 + 12);
  assert.throws(() => readImports(pe), /maps to no section/);
});

test('a descriptor table with no zero terminator stops at the end of the data', () => {
  const pe = buildPe({ imports: ['a.dll', 'b.dll', 'c.dll'], terminate: false });
  // Drop the names' tail so the unterminated walk runs off the file end.
  const cut = pe.subarray(0, 0x200 + 4 * 20 + 8);
  assert.throws(() => readImports(cut), /not a valid PE32\+ file/);
});

test('readImports keeps mixed-case duplicates as written; the closure holds one entry', () => {
  assert.deepEqual(readImports(buildPe({ imports: ['LIBPQ.dll', 'libpq.dll'] })), ['LIBPQ.dll', 'libpq.dll']);
  const { bin, systemRoot } = synthetic((b) => {
    put(path.join(b, 'postgrest.exe'), { imports: ['LIBPQ.dll', 'libpq.DLL', 'LibPq.dll'] });
    put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['LIBDEP.DLL', 'libdep.dll'] });
  });
  const r = closeStack(bin, { systemRoot });
  assert.deepEqual(r.closure, ['pg/bin/libdep.dll', 'pg/bin/libpq.dll']);
  assert.deepEqual(r.copied.sort(), ['libdep.dll', 'libpq.dll']);
});

test('mixed-case duplicates of a missing DLL are reported once per importer', () => {
  const { bin, systemRoot } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['GHOST.dll', 'ghost.DLL'] }));
  assert.throws(() => closeStack(bin, { systemRoot }), (e) => {
    assert.match(e.message, /ghost\.dll \(imported by postgres\.exe\)$/m);
    assert.equal(e.message.match(/ghost\.dll/g).length, 1);
    return true;
  });
});

test('a circular import graph between two DLLs terminates', () => {
  const { bin, systemRoot } = synthetic((b) => {
    put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['a.dll'] });
    put(path.join(b, 'pg', 'bin', 'a.dll'), { imports: ['b.dll'] });
    put(path.join(b, 'pg', 'bin', 'b.dll'), { imports: ['A.DLL'] });
    put(path.join(b, 'pg', 'bin', 'libpq.dll'), { imports: ['libdep.dll'] });
    put(path.join(b, 'pg', 'bin', 'libdep.dll'), { imports: ['LIBPQ.dll'] });
  });
  const r = closeStack(bin, { systemRoot });
  assert.deepEqual(r.closure, ['pg/bin/a.dll', 'pg/bin/b.dll', 'pg/bin/libdep.dll', 'pg/bin/libpq.dll']);
  assert.deepEqual(r.pruned, ['pg/bin/unused.dll']);
});

// ---- closure rules -------------------------------------------------------------

test('a delay-load-only import of a missing non-system DLL exits 1', () => {
  const { bin } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['kernel32.dll'], delay: ['ghost.dll'] }));
  const r = cli(bin);
  assert.equal(r.status, 1, show(r));
  assert.match(r.stderr, /ghost\.dll \(imported by postgres\.exe\)/);
  assert.ok(fs.existsSync(path.join(bin, 'pg', 'bin', 'unused.dll')), 'nothing pruned on failure');
});

test('a delay-load import that resolves is kept in the closure', () => {
  const { bin, systemRoot } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'postgres.exe'), { delay: ['unused.dll'] }));
  const r = closeStack(bin, { systemRoot });
  assert.ok(r.closure.includes('pg/bin/unused.dll'));
  assert.deepEqual(r.pruned, []);
});

test('an unresolved import of a pg/bin DLL (not an exe) exits 1', () => {
  const { bin } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'libdep.dll'), { imports: ['ghost.dll'] }));
  const r = cli(bin);
  assert.equal(r.status, 1, show(r));
  assert.match(r.stderr, /ghost\.dll \(imported by libdep\.dll\)/);
});

test('missing System32 VC runtime fails with the file it looked for and prunes nothing', () => {
  const { bin, systemRoot } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['VCRUNTIME140.dll'] }));
  assert.throws(() => closeStack(bin, { systemRoot }), /vcruntime140\.dll is imported but missing from .*System32/);
  assert.ok(fs.existsSync(path.join(bin, 'pg', 'bin', 'unused.dll')), 'nothing pruned on failure');
});

test('only the VC runtime DLLs actually imported are copied app-local', () => {
  const { bin, systemRoot } = synthetic((b, sr) => {
    put(path.join(b, 'pg', 'bin', 'postgres.exe'), { imports: ['MSVCP140.dll'] });
    for (const f of ['vcruntime140.dll', 'msvcp140.dll']) fs.writeFileSync(path.join(sr, 'System32', f), f);
  });
  const r = closeStack(bin, { systemRoot });
  assert.deepEqual(r.copied.sort(), ['libdep.dll', 'libpq.dll', 'msvcp140.dll', 'pg/bin/msvcp140.dll']);
});

test('an optional language module needing an unshipped runtime is logged, not fatal', () => {
  const lines = [];
  const { bin, systemRoot } = synthetic((b) => {
    put(path.join(b, 'pg', 'lib', 'plperl.dll'), { imports: ['postgres.exe', 'perl540.dll'] });
    put(path.join(b, 'pg', 'lib', 'plpython3.dll'), { imports: ['postgres.exe', 'python312.dll'] });
    put(path.join(b, 'pg', 'lib', 'pltcl.dll'), { imports: ['postgres.exe', 'tcl86t.dll'] });
  });
  closeStack(bin, { systemRoot, log: (s) => lines.push(s) });
  for (const [rt, mod] of [['perl540', 'plperl'], ['python312', 'plpython3'], ['tcl86t', 'pltcl']]) {
    assert.ok(lines.some((l) => l.includes(`${rt}.dll`) && l.includes(`${mod}.dll`)), `${mod} logged: ${lines.join('\n')}`);
  }
});

// The extensions Pandian creates (backend/schema.sql and migrations:
// pgcrypto, pg_trgm; plpgsql is built in) are not optional. If one of them
// imports a DLL the stack lacks, the stack is broken and the script must fail.
for (const [mod, dep] of [['pgcrypto', 'libcrypto-3-x64.dll'], ['pg_trgm', 'libtrgmdep.dll'], ['plpgsql', 'libintl-9.dll']]) {
  test(`a required extension (${mod}) with an unresolved import exits 1`, () => {
    const { bin } = synthetic((b) => put(path.join(b, 'pg', 'lib', `${mod}.dll`), { imports: ['postgres.exe', dep] }));
    const r = cli(bin);
    assert.equal(r.status, 1, `${mod}.dll cannot load without ${dep}, yet the closure passed.\n${show(r)}`);
  });
}

// ---- native stack (copy) -----------------------------------------------------

const NATIVE = process.env.PANDIAN_NATIVE_BIN;
const nativeTest = NATIVE ? test : test.skip;
const SYS_ROOT = process.env.SystemRoot || 'C:\\Windows';

// A copy without pg/share (not read by the closure or --version) that is
// removed as soon as the test ends: the stack is large and disks fill up.
const copyNative = (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const share = path.join(NATIVE, 'pg', 'share');
  fs.cpSync(NATIVE, bin, { recursive: true, filter: (src) => path.resolve(src) !== path.resolve(share) });
  return bin;
};

/** rel path -> sha256 of every file under dir. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p).replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** Env with PATH stripped to System32 plus the copy, so the host Postgres cannot help. */
const strippedEnv = (bin) => ({
  SystemRoot: SYS_ROOT,
  PATH: [path.join(SYS_ROOT, 'System32'), bin, path.join(bin, 'pg', 'bin')].join(path.delimiter),
});

nativeTest('real stack: a second run copies and prunes nothing and leaves the tree byte-identical', (t) => {
  const bin = copyNative(t);
  const first = cli(bin);
  assert.equal(first.status, 0, show(first));
  const before = snapshot(bin);
  const second = closeStack(bin, { systemRoot: SYS_ROOT });
  assert.deepEqual(second.copied, []);
  assert.deepEqual(second.pruned, []);
  assert.deepEqual(snapshot(bin), before);
});

nativeTest('real stack: after pruning, postgres/initdb/pg_ctl --version run with a stripped PATH', (t) => {
  const bin = copyNative(t);
  const r = closeStack(bin, { systemRoot: SYS_ROOT });
  assert.ok(r.pruned.length > 0, 'the real stack has DLLs to prune (wx*, ...)');
  for (const p of r.pruned) assert.ok(!fs.existsSync(path.join(bin, p)), p);
  for (const exe of ['postgres.exe', 'initdb.exe', 'pg_ctl.exe']) {
    const run = spawnSync(path.join(bin, 'pg', 'bin', exe), ['--version'], { env: strippedEnv(bin), encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, `${exe}: status ${run.status} ${run.error?.message ?? ''}${run.stderr}`);
    assert.match(run.stdout, /\d+\.\d+/);
  }
});

nativeTest('real stack: deleting libcrypto (imported by pgcrypto.dll) exits 1', (t) => {
  const bin = copyNative(t);
  const victim = fs.readdirSync(path.join(bin, 'pg', 'bin')).find((f) => f.toLowerCase() === 'libcrypto-3-x64.dll');
  assert.ok(victim, 'libcrypto-3-x64.dll is in pg/bin');
  assert.ok(readImports(fs.readFileSync(path.join(bin, 'pg', 'lib', 'pgcrypto.dll'))).map((n) => n.toLowerCase()).includes('libcrypto-3-x64.dll'));
  fs.rmSync(path.join(bin, 'pg', 'bin', victim));
  const r = cli(bin);
  assert.equal(r.status, 1, show(r));
  assert.match(r.stderr, /libcrypto-3-x64\.dll/);
});

// That case passes only because postgres.exe also imports libcrypto. This one
// gives the real pgcrypto.dll a dependency nothing else has, by renaming its
// import in place (same length): pgcrypto can no longer load, so the required
// extension is broken and the script must exit 1.
nativeTest('real stack: pgcrypto.dll importing a DLL the stack lacks exits 1', (t) => {
  const bin = copyNative(t);
  const mod = path.join(bin, 'pg', 'lib', 'pgcrypto.dll');
  const buf = fs.readFileSync(mod);
  const at = buf.indexOf(Buffer.from('libcrypto-3-x64.dll\0', 'latin1'));
  assert.ok(at > 0, 'pgcrypto.dll names libcrypto-3-x64.dll');
  buf.write('libcrypto-3-x65.dll', at, 'latin1');
  fs.writeFileSync(mod, buf);
  assert.ok(readImports(buf).includes('libcrypto-3-x65.dll'));
  const r = cli(bin);
  assert.equal(r.status, 1, `pgcrypto.dll cannot load, yet the closure passed.\n${show(r)}`);
  assert.match(r.stderr, /libcrypto-3-x65\.dll \(imported by pgcrypto\.dll\)/);
});
