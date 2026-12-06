// Exercises scripts/fetch-local-stack.sh against stub commands. Nothing here
// touches the network or the real desktop/local-stack: every run copies the
// script into a fresh temp tree and puts a directory of recording stubs
// (uname, npm, curl, tar, unzip, python3, file, go, git, powershell, node)
// first on PATH. Each stub appends its argv to a log the assertions read.
//
// The real Postgres/PostgREST artifacts cannot be reproduced offline, so the
// success paths use a `node` shim that reports the pinned digest for the hash
// check only when a test opts in (STUB_HASH_PASS). The rejection paths use the
// real node hash of a fixture that cannot match the pin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'fetch-local-stack.sh');
const SCRIPT_TEXT = fs.readFileSync(SCRIPT, 'utf8');
const REAL_LOCAL_STACK = path.join(HERE, '..', 'local-stack');
const fwd = (p) => p.replace(/\\/g, '/');

// Git for Windows' bin/bash.exe is a launcher that PREPENDS /mingw64/bin and
// /usr/bin to PATH, which would shadow the uname/curl/unzip stubs with the
// real tools (and let curl hit the network). usr/bin/bash.exe keeps PATH as
// given; Git's usr/bin is appended as a fallback for tar, mktemp, etc.
const GIT_USR_BIN = 'C:/Program Files/Git/usr/bin';
const BASH = process.platform === 'win32' && fs.existsSync(`${GIT_USR_BIN}/bash.exe`)
  ? `${GIT_USR_BIN}/bash.exe`
  : 'bash';
const PATH_TAIL = process.platform === 'win32' && fs.existsSync(GIT_USR_BIN)
  ? `${path.delimiter}${GIT_USR_BIN}`
  : '';
const STUBBED = ['uname', 'npm', 'curl', 'tar', 'unzip', 'python3', 'file', 'go', 'git', 'powershell', 'node'];

function pinsFor(label) {
  const start = SCRIPT_TEXT.indexOf(`${label})`);
  assert.ok(start >= 0, `no case arm ${label}`);
  const arm = SCRIPT_TEXT.slice(start, SCRIPT_TEXT.indexOf(';;', start));
  return {
    pgSha512: /PG_SHA512="([^"]+)"/.exec(arm)?.[1],
    pgrstSha256: /PGRST_SHA256="([^"]+)"/.exec(arm)?.[1],
    pgrstAsset: /PGRST_ASSET="([^"]+)"/.exec(arm)?.[1],
  };
}
const DARWIN_PINS = pinsFor('Darwin-arm64');
const WIN_PINS = pinsFor('MINGW*-x86_64|MSYS*-x86_64');

const STUBS = {
  uname: `
echo "uname $*" >> "$STUB_LOG"
case "$1" in -m) echo "$STUB_ARCH" ;; *) echo "$STUB_OS" ;; esac`,
  npm: `
echo "npm $*" >> "$STUB_LOG"
spec="$2"; dest=""
while [ $# -gt 0 ]; do [ "$1" = "--pack-destination" ] && dest="$2"; shift; done
name="\${spec#@embedded-postgres/}"; pkg="\${name%@*}"; ver="\${name##*@}"
cp "$STUB_NPM_TGZ" "$dest/embedded-postgres-$pkg-$ver.tgz"`,
  curl: `
echo "curl $*" >> "$STUB_LOG"
out=""
while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
[ -n "$STUB_CURL_FILE" ] || exit 22
cp "$STUB_CURL_FILE" "$out"`,
  tar: `
echo "tar $*" >> "$STUB_LOG"
exec /usr/bin/tar "$@"`,
  unzip: `
echo "unzip $*" >> "$STUB_LOG"
d=""
while [ $# -gt 0 ]; do [ "$1" = "-d" ] && d="$2"; shift; done
printf '#!/bin/sh\\necho "postgrest stub"\\n' > "$d/postgrest.exe"`,
  python3: `
echo "python3 $*" >> "$STUB_LOG"
cat > /dev/null`,
  file: `
echo "file $*" >> "$STUB_LOG"
echo "$1: Mach-O 64-bit executable arm64"`,
  go: `
echo "go $*" >> "$STUB_LOG"
exit 97`,
  git: `
echo "git $*" >> "$STUB_LOG"
exit 97`,
  powershell: `
echo "powershell $*" >> "$STUB_LOG"
exit 97`,
  node: `
if [ "$1" = "-e" ]; then
  case "$2" in
    *'"sha512"'*)
      echo "node -e:sha512 $3" >> "$STUB_LOG"
      case "$STUB_HASH_PASS" in *sha512*) printf '%s' "$STUB_PG_SHA512"; exit 0 ;; esac ;;
    *'"sha256"'*)
      echo "node -e:sha256 $3" >> "$STUB_LOG"
      case "$STUB_HASH_PASS" in *sha256*) printf '%s' "$STUB_PGRST_SHA256"; exit 0 ;; esac ;;
    *) echo "node -e:other" >> "$STUB_LOG" ;;
  esac
else
  echo "node $*" >> "$STUB_LOG"
fi
exec "$REAL_NODE" "$@"`,
};

const RECORDER_MJS = (name) =>
  `import fs from 'node:fs';\nfs.appendFileSync(process.env.STUB_LOG, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n');\n`;

const SHEBANG_BIN = (msg) => `#!/bin/sh\necho "${msg}"\n`;

const roots = [];

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-local-stack-test-'));
  roots.push(root);
  const desktop = path.join(root, 'desktop');
  fs.mkdirSync(path.join(desktop, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(desktop, 'scripts', 'fetch-local-stack.sh'));
  fs.writeFileSync(path.join(desktop, 'scripts', 'relocate-postgrest.mjs'), RECORDER_MJS('relocate'));
  fs.writeFileSync(path.join(desktop, 'scripts', 'fetch-service-notices.mjs'), RECORDER_MJS('notices'));
  const stubs = path.join(root, 'stubs');
  fs.mkdirSync(stubs);
  for (const [name, body] of Object.entries(STUBS)) {
    fs.writeFileSync(path.join(stubs, name), `#!/usr/bin/env bash\n${body.trimStart()}\n`, { mode: 0o755 });
  }
  fs.mkdirSync(path.join(root, 'tmp'));
  fs.mkdirSync(path.join(root, 'fixtures'));
  return { root, desktop, dest: path.join(desktop, 'local-stack', 'bin') };
}

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, { mode: 0o755 });
}

// Builds an npm-style tarball: package/native/{bin,share}. layout 'win' puts
// the extensions at share/extension, 'mac' at share/postgresql/extension.
function buildPgTgz(root, { layout, exe, extensions = ['pgcrypto', 'pg_trgm'] }) {
  const src = path.join(root, 'fixtures', `pg-src-${layout}-${extensions.length}`);
  const native = path.join(src, 'package', 'native');
  writeFile(path.join(native, 'bin', `postgres${exe}`), SHEBANG_BIN('postgres (PostgreSQL) 17.10 fixture'));
  const extDir = layout === 'win'
    ? path.join(native, 'share', 'extension')
    : path.join(native, 'share', 'postgresql', 'extension');
  for (const e of extensions) writeFile(path.join(extDir, `${e}.control`), `# ${e}\n`);
  writeFile(path.join(native, 'pg-symlinks.json'), '[]\n');
  const name = `pg-${layout}-${extensions.length}.tgz`;
  const out = path.join(root, 'fixtures', name);
  // Relative names only: GNU tar reads "G:/..." as a remote host:path.
  const r = spawnSync(BASH, ['-c', 'cd "$1" && /usr/bin/tar -czf "$2" -C "$3" package', '_',
    fwd(path.join(root, 'fixtures')), name, path.basename(src)]);
  assert.equal(r.status, 0, `fixture tar failed: ${r.stderr}`);
  return out;
}

function fixtureBlob(root, name, content = 'tampered artifact, not the pinned release\n') {
  const p = path.join(root, 'fixtures', name);
  fs.writeFileSync(p, content);
  return p;
}

function snapshot(dir) {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      const rel = fwd(path.relative(dir, p));
      if (ent.isDirectory()) { out.set(rel + '/', 'dir'); walk(p); }
      else { const s = fs.statSync(p); out.set(rel, `${s.size}:${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return out;
}

function changedPaths(beforeSnap, afterSnap) {
  const changed = [];
  for (const [k, v] of afterSnap) if (beforeSnap.get(k) !== v) changed.push(k);
  for (const k of beforeSnap.keys()) if (!afterSnap.has(k)) changed.push(k);
  return changed;
}

function run(ctx, { os: unameS, arch, env = {}, pins }) {
  const log = path.join(ctx.root, 'stub.log');
  fs.writeFileSync(log, '');
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.toUpperCase() === 'PATH') delete base[k];
  delete base.PANDIAN_LOCAL_FETCH_ONLY;
  const p = pins ?? {};
  const fullEnv = {
    ...base,
    PATH: `${path.join(ctx.root, 'stubs')}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}${PATH_TAIL}`,
    TMPDIR: fwd(path.join(ctx.root, 'tmp')),
    STUB_LOG: fwd(log),
    STUB_OS: unameS,
    STUB_ARCH: arch,
    REAL_NODE: fwd(process.execPath),
    STUB_PG_SHA512: p.pgSha512 ?? '',
    STUB_PGRST_SHA256: p.pgrstSha256 ?? '',
    ...env,
  };
  // Hard guard: refuse to run the script unless every stub wins PATH lookup,
  // so a shadowed curl/npm/git can never reach the network.
  const probe = spawnSync(BASH, ['-c', 'for c in "$@"; do command -v "$c"; done', '_', ...STUBBED], {
    env: fullEnv, encoding: 'utf8',
  });
  const stubDir = fwd(path.join(ctx.root, 'stubs')).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  const resolved = probe.stdout.split('\n').filter(Boolean);
  assert.equal(resolved.length, STUBBED.length, `stub probe failed: ${probe.stdout}${probe.stderr}`);
  for (const r of resolved) {
    assert.ok(fwd(r).toLowerCase().startsWith(stubDir.toLowerCase()) || fwd(r).toLowerCase().startsWith(fwd(path.join(ctx.root, 'stubs')).toLowerCase()),
      `stub shadowed by ${r}; refusing to run`);
  }
  const before = snapshot(ctx.desktop);
  const r = spawnSync(BASH, [fwd(path.join(ctx.desktop, 'scripts', 'fetch-local-stack.sh'))], {
    cwd: ctx.root,
    env: fullEnv,
    encoding: 'utf8',
    timeout: 60_000,
  });
  const after = snapshot(ctx.desktop);
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    lines,
    ran: (cmd) => lines.filter((l) => l.startsWith(cmd + ' ')),
    changed: changedPaths(before, after),
    tmpLeft: fs.readdirSync(path.join(ctx.root, 'tmp')),
  };
}

const show = (r) => `status=${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}\nlog:\n${r.lines.join('\n')}`;

function assertOnlyDestWritten(r) {
  const outside = r.changed.filter((c) => !c.startsWith('local-stack/'));
  assert.deepEqual(outside, [], `wrote outside DEST: ${outside}`);
  const notBin = r.changed.filter((c) => c !== 'local-stack/' && !c.startsWith('local-stack/bin/'));
  assert.deepEqual(notBin, [], `wrote outside local-stack/bin: ${notBin}`);
  assert.deepEqual(r.tmpLeft, [], 'WORK temp dir was not cleaned up');
}

function assertNoNetworkOrBuild(r) {
  for (const cmd of ['go', 'git', 'powershell']) assert.deepEqual(r.ran(cmd), [], `${cmd} must not run`);
}

let realSnap;
before(() => { realSnap = snapshot(REAL_LOCAL_STACK); });
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  assert.deepEqual(changedPaths(realSnap, snapshot(REAL_LOCAL_STACK)), [], 'real desktop/local-stack was modified');
});

// ---- AC4 (static): both platforms carry pinned digests ----------------------

test('AC1/AC4: both platform arms pin a base64 sha512 and a hex sha256', () => {
  for (const pins of [DARWIN_PINS, WIN_PINS]) {
    assert.match(pins.pgSha512 ?? '', /^[A-Za-z0-9+/]{86}==$/);
    assert.match(pins.pgrstSha256 ?? '', /^[0-9a-f]{64}$/);
  }
  assert.notEqual(DARWIN_PINS.pgSha512, WIN_PINS.pgSha512);
  assert.equal(DARWIN_PINS.pgrstAsset, 'postgrest-$POSTGREST_VERSION-macos-aarch64.tar.xz');
  assert.equal(WIN_PINS.pgrstAsset, 'postgrest-$POSTGREST_VERSION-windows-x86-64.zip');
});

// ---- AC5: unsupported platforms --------------------------------------------

for (const [unameS, arch] of [
  ['Linux', 'x86_64'],
  ['Darwin', 'x86_64'],
  ['MINGW64_NT-10.0-26100', 'aarch64'],
  ['MINGW32_NT-10.0-26100', 'i686'],
  ['CYGWIN_NT-10.0', 'x86_64'],
  ['', ''],
]) {
  test(`AC5: ${unameS || '(empty uname)'} ${arch || '(empty)'} is rejected with a clear message`, () => {
    const ctx = mkRoot();
    const r = run(ctx, { os: unameS, arch });
    assert.notEqual(r.status, 0, show(r));
    assert.match(r.stderr, new RegExp(`Unsupported platform ${unameS}-${arch}: need macOS arm64 or Windows x64`), show(r));
    assert.deepEqual(r.ran('npm'), []);
    assert.deepEqual(r.ran('curl'), []);
    assert.equal(fs.existsSync(path.join(ctx.desktop, 'local-stack')), false, 'nothing may be created');
  });
}

// ---- AC1: Postgres on Windows ----------------------------------------------

test('AC1: MINGW64 x86_64 + tampered PG tgz exits before unpacking', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'win', exe: '.exe' })) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /Postgres tarball sha512 mismatch/, show(r));
  const npm = r.ran('npm');
  assert.equal(npm.length, 1, show(r));
  assert.match(npm[0], /^npm pack @embedded-postgres\/windows-x64@17\.10\.0-beta\.17 --pack-destination /);
  assert.deepEqual(r.ran('tar'), [], 'tar must not run before verification');
  assert.equal(fs.existsSync(path.join(ctx.dest, 'pg')), false);
  assert.deepEqual(r.ran('curl'), []);
  assertOnlyDestWritten(r);
});

test('AC1: MSYS_NT x86_64 is accepted as Windows (fetches windows-x64)', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'MSYS_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_NPM_TGZ: fwd(fixtureBlob(ctx.root, 'bad.tgz')) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.doesNotMatch(r.stderr, /Unsupported platform/);
  assert.match(r.stderr, /Postgres tarball sha512 mismatch/, show(r));
  assert.match(r.ran('npm')[0] ?? '', /@embedded-postgres\/windows-x64@17\.10\.0-beta\.17/);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'pg')), false);
});

test('AC1: MINGW verified PG tgz unpacks, skips symlink rebuild, checks share/extension (ONLY=postgres)', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64', pins: WIN_PINS,
    env: {
      PANDIAN_LOCAL_FETCH_ONLY: 'postgres',
      STUB_HASH_PASS: 'sha512',
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'win', exe: '.exe' })),
    },
  });
  assert.equal(r.status, 0, show(r));
  assert.equal(r.ran('node -e:sha512').length, 1, 'the tgz must be hashed');
  assert.ok(fs.existsSync(path.join(ctx.dest, 'pg', 'bin', 'postgres.exe')));
  assert.ok(fs.existsSync(path.join(ctx.dest, 'pg', 'share', 'extension', 'pgcrypto.control')));
  assert.deepEqual(r.ran('python3'), [], 'symlink rebuild must be skipped on Windows');
  assert.match(r.stdout, /Done \(PANDIAN_LOCAL_FETCH_ONLY=postgres\)/);
  assert.match(r.stdout, /postgres \(PostgreSQL\) 17\.10 fixture/);
  assert.deepEqual(r.ran('curl'), [], 'ONLY=postgres must stop before PostgREST');
  assert.deepEqual(r.ran('relocate'), []);
  assertNoNetworkOrBuild(r);
  assertOnlyDestWritten(r);
});

test('AC1: MINGW rejects a PG build whose extensions are only under share/postgresql/extension', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64', pins: WIN_PINS,
    env: {
      PANDIAN_LOCAL_FETCH_ONLY: 'postgres',
      STUB_HASH_PASS: 'sha512',
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'mac', exe: '.exe' })),
    },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.doesNotMatch(r.stdout, /Done/);
});

test('AC1: MINGW rejects a PG build missing pg_trgm.control', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64', pins: WIN_PINS,
    env: {
      PANDIAN_LOCAL_FETCH_ONLY: 'postgres',
      STUB_HASH_PASS: 'sha512',
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'win', exe: '.exe', extensions: ['pgcrypto'] })),
    },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.doesNotMatch(r.stdout, /Done/);
});

test('ONLY=postgres on MINGW with postgres.exe already present skips npm and curl', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres.exe'), SHEBANG_BIN('postgres (PostgreSQL) cached'));
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { PANDIAN_LOCAL_FETCH_ONLY: 'postgres' },
  });
  assert.equal(r.status, 0, show(r));
  assert.match(r.stdout, /already present, skipping/);
  assert.match(r.stdout, /postgres \(PostgreSQL\) cached/);
  assert.deepEqual(r.ran('npm'), []);
  assert.deepEqual(r.ran('curl'), []);
  assertOnlyDestWritten(r);
});

// ---- AC2: PostgREST on Windows ---------------------------------------------

test('AC2: MINGW + tampered PostgREST zip exits non-zero with no postgrest.exe', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres.exe'), SHEBANG_BIN('postgres cached'));
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_CURL_FILE: fwd(fixtureBlob(ctx.root, 'bad.zip')) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /PostgREST asset sha256 mismatch/, show(r));
  const curl = r.ran('curl');
  assert.equal(curl.length, 1, show(r));
  assert.match(curl[0], /https:\/\/github\.com\/PostgREST\/postgrest\/releases\/download\/v14\.12\/postgrest-v14\.12-windows-x86-64\.zip$/);
  assert.deepEqual(r.ran('unzip'), [], 'unzip must not run before verification');
  assert.equal(fs.existsSync(path.join(ctx.dest, 'postgrest.exe')), false);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'postgrest')), false);
  assertOnlyDestWritten(r);
});

test('AC2/AC3: MINGW verified PostgREST zip yields postgrest.exe and never runs relocate', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres.exe'), SHEBANG_BIN('postgres cached'));
  // GoTrue is out of W1 scope; a cached binary plus the `file` stub keep the
  // run from reaching the Go build.
  writeFile(path.join(ctx.dest, 'gotrue'), SHEBANG_BIN('gotrue cached'));
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64', pins: WIN_PINS,
    env: { STUB_HASH_PASS: 'sha256', STUB_CURL_FILE: fwd(fixtureBlob(ctx.root, 'ok.zip')) },
  });
  assert.equal(r.status, 0, show(r));
  assert.equal(r.ran('node -e:sha256').length, 1);
  assert.equal(r.ran('unzip').length, 1);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'postgrest.exe')));
  assert.deepEqual(r.ran('tar'), [], 'the zip must not go through tar -xJ');
  assert.deepEqual(r.ran('relocate'), [], 'relocate-postgrest must not run on Windows');
  assert.equal(r.ran('notices').length, 1);
  assertNoNetworkOrBuild(r);
  assertOnlyDestWritten(r);
});

// ---- AC3/AC4: macOS ---------------------------------------------------------

test('AC3: Darwin arm64 invokes relocate-postgrest on DEST', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  writeFile(path.join(ctx.dest, 'gotrue'), SHEBANG_BIN('gotrue cached'));
  const r = run(ctx, { os: 'Darwin', arch: 'arm64' });
  assert.equal(r.status, 0, show(r));
  assert.deepEqual(r.ran('relocate'), ['relocate local-stack/bin']);
  assert.deepEqual(r.ran('npm'), []);
  assert.deepEqual(r.ran('curl'), []);
  assertNoNetworkOrBuild(r);
  assertOnlyDestWritten(r);
});

test('AC4: Darwin arm64 + tampered PG tgz exits before unpacking', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64',
    env: { STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'mac', exe: '' })) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /Postgres tarball sha512 mismatch/, show(r));
  assert.match(r.ran('npm')[0] ?? '', /^npm pack @embedded-postgres\/darwin-arm64@17\.10\.0-beta\.17 /);
  assert.deepEqual(r.ran('tar'), []);
  assert.deepEqual(r.ran('python3'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'pg')), false);
});

test('AC4: Darwin arm64 + tampered PostgREST tar.xz exits non-zero with no binary', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64',
    env: { STUB_CURL_FILE: fwd(fixtureBlob(ctx.root, 'bad.tar.xz')) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /PostgREST asset sha256 mismatch/, show(r));
  assert.match(r.ran('curl')[0] ?? '', /\/v14\.12\/postgrest-v14\.12-macos-aarch64\.tar\.xz$/);
  assert.deepEqual(r.ran('tar'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'postgrest')), false);
  assert.deepEqual(r.ran('relocate'), [], 'relocate must not run after a failed fetch');
});

test('AC4: Darwin arm64 verified PG tgz still rebuilds symlinks and checks share/postgresql/extension', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64', pins: DARWIN_PINS,
    env: {
      PANDIAN_LOCAL_FETCH_ONLY: 'postgres',
      STUB_HASH_PASS: 'sha512',
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'mac', exe: '' })),
    },
  });
  assert.equal(r.status, 0, show(r));
  assert.deepEqual(r.ran('python3'), ['python3 - local-stack/bin/pg']);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'pg', 'share', 'postgresql', 'extension', 'pg_trgm.control')));
  assert.deepEqual(r.ran('curl'), []);
  assertOnlyDestWritten(r);
});

test('AC4: Darwin rejects a PG build laid out the Windows way (share/extension)', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64', pins: DARWIN_PINS,
    env: {
      PANDIAN_LOCAL_FETCH_ONLY: 'postgres',
      STUB_HASH_PASS: 'sha512',
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'win', exe: '' })),
    },
  });
  assert.notEqual(r.status, 0, show(r));
});
