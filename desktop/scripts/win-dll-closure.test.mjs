// Unit cases build a tiny synthetic PE32+ in memory. The native cases run only
// when PANDIAN_NATIVE_BIN points at a fetched Windows local-stack/bin, and
// always work on a COPY of it in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeStack, readImports } from './win-dll-closure.mjs';

/**
 * A minimal PE32+: one .idata section at RVA 0x1000 / file offset 0x200 that
 * holds descriptors (import and/or delay-load) followed by the names.
 */
function buildPe({ imports = [], delay = [], withDirs = true } = {}) {
  const idata = Buffer.alloc(0x400);
  let cursor = 0;
  const putName = (n) => { const at = cursor; idata.write(n + '\0', at, 'latin1'); cursor += n.length + 1; return at; };
  const importTable = (imports.length + 1) * 20;
  const delayTable = (delay.length + 1) * 32;
  cursor = importTable + delayTable;
  imports.forEach((n, i) => idata.writeUInt32LE(0x1000 + putName(n), i * 20 + 12));
  delay.forEach((n, i) => idata.writeUInt32LE(0x1000 + putName(n), importTable + i * 32 + 4));
  const optSize = 112 + 16 * 8;
  const head = Buffer.alloc(0x200);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(0x80, 0x3c);
  head.write('PE\0\0', 0x80, 'latin1');
  head.writeUInt16LE(0x8664, 0x84);
  head.writeUInt16LE(1, 0x86); // sections
  head.writeUInt16LE(optSize, 0x94);
  const opt = 0x98;
  head.writeUInt16LE(0x20b, opt);
  head.writeUInt32LE(16, opt + 108);
  if (withDirs && imports.length) { head.writeUInt32LE(0x1000, opt + 112 + 8); head.writeUInt32LE(importTable, opt + 116 + 8); }
  if (withDirs && delay.length) { head.writeUInt32LE(0x1000 + importTable, opt + 112 + 13 * 8); head.writeUInt32LE(delayTable, opt + 116 + 13 * 8); }
  const sec = opt + optSize;
  head.write('.idata', sec, 'latin1');
  head.writeUInt32LE(0x400, sec + 8); // virtual size
  head.writeUInt32LE(0x1000, sec + 12); // virtual address
  head.writeUInt32LE(0x400, sec + 16); // raw size
  head.writeUInt32LE(0x200, sec + 20); // raw pointer
  return Buffer.concat([head, idata]);
}

test('readImports lists the imported DLL names', () => {
  assert.deepEqual(readImports(buildPe({ imports: ['KERNEL32.dll', 'libpq.dll'] })), ['KERNEL32.dll', 'libpq.dll']);
});

test('readImports includes delay-load imports', () => {
  assert.deepEqual(readImports(buildPe({ imports: ['a.dll'], delay: ['b.dll'] })), ['a.dll', 'b.dll']);
});

test('readImports returns an empty list for a PE without an import directory', () => {
  assert.deepEqual(readImports(buildPe()), []);
});

test('readImports rejects garbage and truncated files with a clear error', () => {
  const pe = buildPe({ imports: ['a.dll'] });
  assert.throws(() => readImports(Buffer.from('hello')), /not a valid PE32\+ file/);
  assert.throws(() => readImports(Buffer.alloc(0x200)), /missing MZ signature/);
  assert.throws(() => readImports(pe.subarray(0, 0x90)), /not a valid PE32\+ file/);
  assert.throws(() => readImports(pe.subarray(0, 0x210)), /not a valid PE32\+ file/);
  const pe32 = Buffer.from(pe);
  pe32.writeUInt16LE(0x10b, 0x98);
  assert.throws(() => readImports(pe32), /not PE32\+/);
});

// ---- closeStack on a synthetic stack ----------------------------------------

const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'win-dll-closure-')); roots.push(d); return d; };
const put = (p, imports) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buildPe({ imports })); };

function synthetic(extra = () => {}) {
  const root = tmp();
  const bin = path.join(root, 'bin');
  const sys32 = path.join(root, 'Windows', 'System32');
  fs.mkdirSync(sys32, { recursive: true });
  fs.writeFileSync(path.join(sys32, 'VCRUNTIME140.dll'), 'vc');
  put(path.join(bin, 'postgrest.exe'), ['KERNEL32.dll', 'LIBPQ.DLL']);
  put(path.join(bin, 'pg', 'bin', 'postgres.exe'), ['KERNEL32.dll', 'VCRUNTIME140.dll', 'libssl.dll']);
  put(path.join(bin, 'pg', 'bin', 'libpq.dll'), ['api-ms-win-crt-runtime-l1-1-0.dll', 'libdep.dll']);
  put(path.join(bin, 'pg', 'bin', 'libdep.dll'), ['ws2_32.dll']);
  put(path.join(bin, 'pg', 'bin', 'libssl.dll'), ['kernel32.dll']);
  put(path.join(bin, 'pg', 'bin', 'wxjunk.dll'), ['kernel32.dll']);
  put(path.join(bin, 'pg', 'lib', 'pgcrypto.dll'), ['postgres.exe', 'libcrypto-x.dll']);
  put(path.join(bin, 'pg', 'bin', 'libcrypto-x.dll'), ['kernel32.dll']);
  put(path.join(bin, 'pg', 'lib', 'plperl.dll'), ['perl540.dll']);
  extra(bin);
  return { bin, systemRoot: path.join(root, 'Windows') };
}

test('closeStack resolves case-insensitively, copies the libpq closure and VC runtime, prunes pg/bin', () => {
  const { bin, systemRoot } = synthetic();
  const r = closeStack(bin, { systemRoot });
  for (const f of ['libpq.dll', 'libdep.dll']) assert.ok(fs.existsSync(path.join(bin, f)), f);
  assert.ok(fs.existsSync(path.join(bin, 'VCRUNTIME140.dll')) || fs.existsSync(path.join(bin, 'vcruntime140.dll')));
  assert.ok(fs.readdirSync(path.join(bin, 'pg', 'bin')).some((f) => f.toLowerCase() === 'vcruntime140.dll'));
  assert.deepEqual(r.pruned, ['pg/bin/wxjunk.dll']);
  assert.ok(fs.existsSync(path.join(bin, 'pg', 'bin', 'libcrypto-x.dll')), 'extension dependency kept');
  assert.ok(fs.existsSync(path.join(bin, 'pg', 'lib', 'pgcrypto.dll')) && fs.existsSync(path.join(bin, 'pg', 'lib', 'plperl.dll')),
    'pg/lib modules are never pruned');
  assert.deepEqual(closeStack(bin, { systemRoot }).pruned, [], 'second run is a no-op');
});

test('closeStack fails listing an import found nowhere', () => {
  const { bin, systemRoot } = synthetic((b) => put(path.join(b, 'pg', 'bin', 'initdb.exe'), ['kernel32.dll', 'nowhere.dll']));
  assert.throws(() => closeStack(bin, { systemRoot }), /nowhere\.dll \(imported by initdb\.exe\)/);
});

test('closeStack surfaces a corrupt binary instead of crashing', () => {
  const { bin, systemRoot } = synthetic((b) => fs.writeFileSync(path.join(b, 'gotrue.exe'), 'garbage'));
  assert.throws(() => closeStack(bin, { systemRoot }), /not a valid PE32\+ file/);
});

// ---- native: a real fetched stack, on a copy --------------------------------

const NATIVE = process.env.PANDIAN_NATIVE_BIN;
const nativeTest = NATIVE ? test : test.skip;

nativeTest('native: closure is self-sufficient and launches without any host PostgreSQL on PATH', () => {
  const root = tmp();
  const bin = path.join(root, 'bin');
  fs.cpSync(NATIVE, bin, { recursive: true });
  const libsBefore = fs.readdirSync(path.join(bin, 'pg', 'lib')).sort();
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const r = closeStack(bin, { systemRoot: sysRoot });

  const lc = (d) => fs.readdirSync(d).map((f) => f.toLowerCase());
  for (const f of ['libpq.dll', 'libintl-9.dll', 'libiconv-2.dll', 'libwinpthread-1.dll', 'libssl-3-x64.dll', 'libcrypto-3-x64.dll']) {
    assert.ok(lc(bin).includes(f), `${f} beside postgrest.exe`);
  }
  assert.ok(lc(bin).includes('vcruntime140.dll') && lc(path.join(bin, 'pg', 'bin')).includes('vcruntime140.dll'));
  assert.deepEqual(fs.readdirSync(path.join(bin, 'pg', 'lib')).sort(), libsBefore, 'pg/lib untouched');
  for (const f of ['pgcrypto.dll', 'pg_trgm.dll', 'plpgsql.dll']) assert.ok(lc(path.join(bin, 'pg', 'lib')).includes(f), f);
  for (const p of r.pruned) assert.ok(!fs.existsSync(path.join(bin, p)), p);

  // Every import of every exe/DLL outside pg/lib resolves inside the copy or is a system DLL.
  const second = closeStack(bin, { systemRoot: sysRoot });
  assert.deepEqual(second.copied, []);

  // PATH holds only System32 and the copy: a DLL that resolved through the
  // host's PostgreSQL install would now fail to load.
  const env = { SystemRoot: sysRoot, PATH: [path.join(sysRoot, 'System32'), bin, path.join(bin, 'pg', 'bin')].join(path.delimiter) };
  for (const [exe, arg, re] of [
    [path.join(bin, 'postgrest.exe'), '--version', /PostgREST/i],
    [path.join(bin, 'pg', 'bin', 'postgres.exe'), '--version', /postgres \(PostgreSQL\)/],
  ]) {
    const run = spawnSync(exe, [arg], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, `${exe}: status ${run.status} ${run.error?.message ?? ''}${run.stderr}`);
    assert.match(run.stdout, re);
  }
});
