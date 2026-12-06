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
import zlib from 'node:zlib';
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
const GIT_USR_BIN = process.platform === 'win32'
  ? [process.env.ProgramW6432, process.env.ProgramFiles, 'C:/Program Files']
    .filter(Boolean).map((d) => `${d.replaceAll('\\', '/')}/Git/usr/bin`)
    .find((d) => fs.existsSync(`${d}/bash.exe`))
  : undefined;
// Absolute, resolved once before any PATH manipulation: a run that hides a
// command from PATH must never be able to hide bash itself.
function findOnPath(name) {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    const p = path.join(dir, name);
    if (dir && fs.existsSync(p)) return p;
  }
  return name;
}
const BASH = GIT_USR_BIN ? `${GIT_USR_BIN}/bash.exe` : findOnPath('bash');
const PATH_TAIL = GIT_USR_BIN ? `${path.delimiter}${GIT_USR_BIN}` : '';
const GOTRUE_PATCH = 'gotrue-v2.189.0-windows-reuseport.patch';
const GOTRUE_COMMIT = /GOTRUE_COMMIT="([0-9a-f]{40})"/.exec(SCRIPT_TEXT)?.[1];
const PE = 'PE32+ executable (console) x86-64, for MS Windows';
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
const LINUX_PINS = pinsFor('Linux-x86_64');
const GOTRUE_ASSET_SHA256 = /GOTRUE_SHA256="([0-9a-f]{64})"/.exec(SCRIPT_TEXT)?.[1];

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
out=""; all="$*"
while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
src="$STUB_CURL_FILE"
case "$all" in *"/auth-"*) [ -z "$STUB_CURL_AUTH_FILE" ] || src="$STUB_CURL_AUTH_FILE" ;; esac
[ -n "$src" ] || exit 22
cp "$src" "$out"`,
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
echo "$1: \${STUB_FILE_KIND:-Mach-O 64-bit executable arm64}"`,
  go: `
echo "go GOOS=$GOOS GOARCH=$GOARCH CGO_ENABLED=$CGO_ENABLED $*" >> "$STUB_LOG"
out=""
while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
# STUB_GO_PARTIAL: a compile that dies after writing part of its output.
[ -z "$STUB_GO_PARTIAL" ] || { printf 'MZpartial' > "$out"; exit 2; }
[ -n "$STUB_GO_OK" ] || exit 97
printf '#!/bin/sh\necho gotrue stub\n' > "$out"`,
  git: `
echo "git $*" >> "$STUB_LOG"
[ -n "$STUB_GIT_HEAD" ] || exit 97
case "$1" in
  clone|-c) for dir; do :; done; mkdir -p "$dir/migrations"; echo m > "$dir/migrations/1.sql" ;;
  -C)
    [ "$3" = rev-parse ] && echo "$STUB_GIT_HEAD"
    if [ "$3" = apply ]; then
      # Like real git: a missing patch file is fatal (128); STUB_GIT_APPLY_FAIL
      # models a patch that no longer applies to the tree.
      [ -f "$4" ] || { echo "error: can't open patch '$4'" >&2; exit 128; }
      [ -z "$STUB_GIT_APPLY_FAIL" ] || { echo "error: patch failed: cmd/serve_cmd.go:5" >&2; exit 1; }
    fi ;;
esac
exit 0`,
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
      case "$3" in
        */auth-*) case "$STUB_HASH_PASS" in *gotrue*) printf '%s' "$STUB_GOTRUE_SHA256"; exit 0 ;; esac ;;
        *) case "$STUB_HASH_PASS" in *sha256*) printf '%s' "$STUB_PGRST_SHA256"; exit 0 ;; esac ;;
      esac ;;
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
  fs.mkdirSync(path.join(desktop, 'scripts', 'patches'));
  fs.copyFileSync(path.join(HERE, 'patches', GOTRUE_PATCH), path.join(desktop, 'scripts', 'patches', GOTRUE_PATCH));
  fs.writeFileSync(path.join(desktop, 'scripts', 'relocate-postgrest.mjs'), RECORDER_MJS('relocate'));
  fs.writeFileSync(path.join(desktop, 'scripts', 'win-dll-closure.mjs'), RECORDER_MJS('closure'));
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

// PATH minus the omitted commands. A directory that holds one is replaced by a
// mirror of itself without it, so its other tools (bash, cp, tar in /usr/bin)
// stay reachable. Where links cannot be made (Windows) the directory is dropped.
// MIRROR-START
function pathWithout(pathValue, omit, mirrorRoot, link = fs.symlinkSync) {
  const names = new Set(omit.flatMap((c) => [c, `${c}.exe`, `${c}.cmd`, `${c}.bat`]));
  const holds = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => names.has(f));
  return pathValue.split(path.delimiter).flatMap((dir, i) => {
    if (!dir || !holds(dir)) return [dir];
    const mirror = path.join(mirrorRoot, `mirror-${i}`);
    fs.mkdirSync(mirror, { recursive: true });
    try {
      for (const f of fs.readdirSync(dir)) if (!names.has(f)) link(path.join(dir, f), path.join(mirror, f));
    } catch {
      return [];
    }
    return [mirror];
  }).join(path.delimiter);
}
// MIRROR-END

// omit: stubbed commands deleted for this run only. The guard then demands that
// they resolve nowhere on PATH, so a real host install can never stand in.
function run(ctx, { os: unameS, arch, env = {}, pins, omit = [] }) {
  for (const name of omit) {
    assert.ok(STUBBED.includes(name), `omit only removes stubs: ${name}`);
    fs.rmSync(path.join(ctx.root, 'stubs', name), { force: true });
  }
  const stubbed = STUBBED.filter((c) => !omit.includes(c));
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
    STUB_GOTRUE_SHA256: GOTRUE_ASSET_SHA256 ?? '',
    ...env,
  };
  // A host may legitimately have an omitted command installed (CI runners
  // install Go on purpose): drop every PATH entry holding it for this run only.
  // The guard below still refuses if it resolves afterwards.
  if (omit.length) {
    const key = Object.keys(fullEnv).find((k) => k.toUpperCase() === 'PATH');
    fullEnv[key] = pathWithout(fullEnv[key], omit, path.join(ctx.root, 'mirrors'));
  }
  // Hard guard: refuse to run the script unless every stub wins PATH lookup,
  // so a shadowed curl/npm/git can never reach the network.
  // Directories are compared as bash sees them (`pwd -P`), so /tmp vs
  // /private/tmp on macOS and C:\ vs /c/ forms on Windows cannot disagree.
  const dirsOf = spawnSync(BASH, ['-c',
    'for c in "$@"; do p=$(command -v "$c") || exit 1; (cd "$(dirname "$p")" && pwd -P); done', '_', ...stubbed], {
    env: fullEnv, encoding: 'utf8',
  });
  assert.ifError(dirsOf.error);
  const stubDirOut = spawnSync(BASH, ['-c', 'cd "$1" && pwd -P', '_', fwd(path.join(ctx.root, 'stubs'))], { encoding: 'utf8' });
  assert.ifError(stubDirOut.error);
  const stubDirP = stubDirOut.stdout.trim();
  const resolved = dirsOf.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  assert.ok(stubDirP, 'could not resolve the stub dir');
  assert.equal(resolved.length, stubbed.length, `stub probe failed: ${dirsOf.stdout}${dirsOf.stderr}`);
  if (omit.length) {
    const absent = spawnSync(BASH, ['-c', 'for c in "$@"; do command -v "$c"; done', '_', ...omit], {
      env: fullEnv, encoding: 'utf8',
    });
    assert.ifError(absent.error);
    assert.equal(absent.stdout.trim(), '', `omitted command still on PATH: ${absent.stdout}; refusing to run`);
  }
  resolved.forEach((d, n) => {
    assert.equal(d.toLowerCase(), stubDirP.toLowerCase(),
      `stub ${stubbed[n]} shadowed by a command in ${d}; refusing to run`);
  });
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
  ['Linux', 'aarch64'],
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
    assert.match(r.stderr, new RegExp(`Unsupported platform ${unameS}-${arch}: need macOS arm64, Linux x64 or Windows x64`), show(r));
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
  // A cached PE gotrue.exe plus the `file` stub keep the run from reaching the
  // Go build.
  writeFile(path.join(ctx.dest, 'gotrue.exe'), SHEBANG_BIN('gotrue cached'));
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64', pins: WIN_PINS,
    env: { STUB_HASH_PASS: 'sha256', STUB_FILE_KIND: PE, STUB_CURL_FILE: fwd(fixtureBlob(ctx.root, 'ok.zip')) },
  });
  assert.equal(r.status, 0, show(r));
  assert.equal(r.ran('node -e:sha256').length, 1);
  assert.equal(r.ran('unzip').length, 1);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'postgrest.exe')));
  assert.deepEqual(r.ran('tar'), [], 'the zip must not go through tar -xJ');
  assert.deepEqual(r.ran('relocate'), [], 'relocate-postgrest must not run on Windows');
  assert.deepEqual(r.ran('closure'), ['closure local-stack/bin']);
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
  assert.deepEqual(r.ran('closure'), [], 'the DLL closure is Windows-only');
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

// ---- GoTrue build -----------------------------------------------------------

// Windows with a cached PE Postgres and PostgREST, so only GoTrue is built.
function winGoTrueCtx() {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres.exe'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest.exe'), SHEBANG_BIN('postgrest cached'));
  return ctx;
}

test('GoTrue: the pinned commit is a 40-hex SHA', () => {
  assert.match(GOTRUE_COMMIT ?? '', /^[0-9a-f]{40}$/);
});

test('GoTrue: MINGW builds gotrue.exe from the pinned commit with the carried patch', () => {
  const ctx = winGoTrueCtx();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_FILE_KIND: PE },
  });
  assert.equal(r.status, 0, show(r));
  assert.match(r.ran('git')[0], /^git -c core.autocrlf=false clone --depth 1 --branch v2\.189\.0 https:\/\/github\.com\/supabase\/auth /);
  assert.equal(r.ran('git').filter((l) => / rev-parse HEAD$/.test(l)).length, 1);
  const apply = r.ran('git').filter((l) => / apply /.test(l));
  assert.equal(apply.length, 1, show(r));
  assert.ok(apply[0].endsWith(`/scripts/patches/${GOTRUE_PATCH}`), apply[0]);
  assert.deepEqual(r.ran('go'), ['go GOOS=windows GOARCH=amd64 CGO_ENABLED=0 build -o ' + r.ran('go')[0].split(' -o ')[1]]);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue.exe')));
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue')), false);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue-migrations', '1.sql')));
  assert.ok(r.ran('file').some((l) => l.endsWith('/gotrue.exe')), 'post-build check must inspect gotrue.exe');
  assert.deepEqual(r.ran('relocate'), []);
  assert.deepEqual(r.ran('closure'), ['closure local-stack/bin']);
  assertOnlyDestWritten(r);
});

test('GoTrue: MINGW fails when the clone is not the pinned commit, before apply or build', () => {
  const ctx = winGoTrueCtx();
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: 'f'.repeat(40), STUB_FILE_KIND: PE },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /GoTrue v2\.189\.0 is not commit /, show(r));
  assert.deepEqual(r.ran('git').filter((l) => / apply /.test(l)), []);
  assert.deepEqual(r.ran('go'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue.exe')), false);
});

test('GoTrue: MINGW rebuilds a cached gotrue.exe that is not PE32+', () => {
  const ctx = winGoTrueCtx();
  writeFile(path.join(ctx.dest, 'gotrue.exe'), SHEBANG_BIN('stale'));
  const r = run(ctx, {
    os: 'MINGW64_NT-10.0-26100', arch: 'x86_64',
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT },
  });
  // The `file` stub keeps answering Mach-O, so the post-build PE32+ check fails.
  assert.notEqual(r.status, 0, show(r));
  assert.equal(r.ran('go').length, 1, 'a non-PE cached binary must trigger a rebuild');
});

test('GoTrue: Darwin builds with the Mach-O check, no patch, and the commit pin', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64',
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT },
  });
  assert.equal(r.status, 0, show(r));
  assert.deepEqual(r.ran('git').filter((l) => / apply /.test(l)), []);
  assert.match(r.ran('go')[0], /^go GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 build -o /);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue')));
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue-migrations', '1.sql')));
});

test('GoTrue: Darwin fails on a wrong commit', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  const r = run(ctx, {
    os: 'Darwin', arch: 'arm64',
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: '0'.repeat(40) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /is not commit/, show(r));
  assert.deepEqual(r.ran('go'), []);
});

test('GoTrue: the Go-missing hint names winget/go.dev on Windows and brew on macOS', () => {
  assert.match(SCRIPT_TEXT, /GO_HINT="winget install GoLang\.Go, or https:\/\/go\.dev\/dl"/);
  assert.match(SCRIPT_TEXT, /GO_HINT="brew install go"/);
});

// ---- GoTrue: carried Windows patch (static) ---------------------------------

const PATCH_BYTES = fs.readFileSync(path.join(HERE, 'patches', GOTRUE_PATCH));
const PATCH_TEXT = PATCH_BYTES.toString('utf8');

// { 'cmd/x.go': { added: [...], removed: [...], context: [...], hunks: [...] } }
function parsePatch(text) {
  const files = {};
  for (const chunk of text.split(/^(?=diff --git )/m).filter(Boolean)) {
    const name = /^diff --git a\/(\S+) b\//.exec(chunk)?.[1];
    assert.ok(name, `unparseable patch section: ${chunk.slice(0, 80)}`);
    const f = { added: [], removed: [], context: [], hunks: [] };
    let hunk = null;
    for (const line of chunk.split('\n')) {
      const h = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (h) {
        hunk = { old: Number(h[1] ?? 1), new: Number(h[2] ?? 1), seenOld: 0, seenNew: 0 };
        f.hunks.push(hunk);
        continue;
      }
      if (!hunk) continue;
      if (line.startsWith('+')) { f.added.push(line.slice(1)); hunk.seenNew++; }
      else if (line.startsWith('-')) { f.removed.push(line.slice(1)); hunk.seenOld++; }
      else if (line.startsWith(' ')) { f.context.push(line.slice(1)); hunk.seenOld++; hunk.seenNew++; }
    }
    files[name] = f;
  }
  return files;
}
const PATCH = parsePatch(PATCH_TEXT);
const funcSig = (lines) => /^func (\w+)\(([^)]*)\)\s*([^{]*?)\s*\{/m.exec(lines.join('\n'));

test('patch: LF-only, newline-terminated, touches exactly the three Go files', () => {
  assert.equal(PATCH_BYTES.includes(0x0d), false, 'patch contains CR bytes; git apply would see corrupt hunks');
  assert.equal(PATCH_TEXT.endsWith('\n'), true);
  assert.deepEqual(Object.keys(PATCH).sort(), ['cmd/reuseport_unix.go', 'cmd/reuseport_windows.go', 'cmd/serve_cmd.go']);
});

test('patch: every hunk header matches its line counts', () => {
  for (const [name, f] of Object.entries(PATCH)) {
    assert.ok(f.hunks.length > 0, `${name} has no hunks`);
    for (const h of f.hunks) {
      assert.equal(h.seenOld, h.old, `${name}: old-side count`);
      assert.equal(h.seenNew, h.new, `${name}: new-side count`);
    }
  }
});

test('patch: both new files are created and open with the exact build constraint', () => {
  for (const [name, tag] of [['cmd/reuseport_unix.go', '!windows'], ['cmd/reuseport_windows.go', 'windows']]) {
    const f = PATCH[name];
    assert.match(PATCH_TEXT, new RegExp(`diff --git a/${name} b/${name}\\nnew file mode 100644\\n`));
    assert.deepEqual(f.removed, []);
    assert.deepEqual(f.context, []);
    // A constraint must be line 1 and be followed by a blank line before `package`.
    assert.equal(f.added[0], `//go:build ${tag}`, name);
    assert.equal(f.added[1], '', `${name}: blank line after the build constraint`);
    assert.equal(f.added[2], 'package cmd', name);
    assert.equal(f.added.filter((l) => l.startsWith('//go:build')).length, 1, name);
  }
});

test('patch: the windows variant imports nothing from unix and is a no-op', () => {
  const body = PATCH['cmd/reuseport_windows.go'].added.join('\n');
  assert.doesNotMatch(body, /golang\.org\/x\/sys\/unix/);
  assert.doesNotMatch(body, /\bunix\./);
  assert.match(body, /^import "syscall"$/m);
  assert.match(body, /\{\n\treturn nil\n\}/);
});

test('patch: the unix variant keeps SO_REUSEPORT', () => {
  const body = PATCH['cmd/reuseport_unix.go'].added.join('\n');
  assert.match(body, /"golang\.org\/x\/sys\/unix"/);
  assert.match(body, /unix\.SetsockoptInt\(int\(fd\), unix\.SOL_SOCKET, unix\.SO_REUSEPORT, 1\)/);
});

test('patch: serve_cmd.go drops the x/sys/unix and syscall imports and calls the shared hook', () => {
  const f = PATCH['cmd/serve_cmd.go'];
  assert.ok(f.removed.some((l) => l.trim() === '"golang.org/x/sys/unix"'), 'unix import must be removed');
  assert.ok(f.removed.some((l) => l.trim() === '"syscall"'), 'syscall import must be removed');
  const kept = [...f.added, ...f.context].join('\n');
  assert.doesNotMatch(kept, /golang\.org\/x\/sys\/unix/);
  assert.doesNotMatch(kept, /\bunix\.|\bsyscall\./);
  assert.ok(f.added.some((l) => /net\.ListenConfig\{Control: reusePortControl\}/.test(l)));
});

test('patch: both variants declare the same reusePortControl signature, so either build links', () => {
  const unix = funcSig(PATCH['cmd/reuseport_unix.go'].added);
  const win = funcSig(PATCH['cmd/reuseport_windows.go'].added);
  assert.ok(unix && win, 'both files must declare a func');
  assert.equal(unix[1], 'reusePortControl');
  assert.deepEqual(win.slice(1), unix.slice(1));
  assert.equal(unix[2], 'network, address string, c syscall.RawConn');
  assert.equal(unix[3], 'error');
});

// ---- GoTrue: failure paths --------------------------------------------------

const MINGW = { os: 'MINGW64_NT-10.0-26100', arch: 'x86_64' };
const noBuildOutput = (ctx) => {
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue.exe')), false, 'no gotrue.exe may be left');
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue-migrations')), false, 'no migrations may be installed');
};

test('GoTrue: MINGW with the patch file missing stops at git apply, before go build', () => {
  const ctx = winGoTrueCtx();
  fs.rmSync(path.join(ctx.desktop, 'scripts', 'patches', GOTRUE_PATCH));
  const r = run(ctx, { ...MINGW, env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_FILE_KIND: PE } });
  assert.notEqual(r.status, 0, show(r));
  assert.equal(r.ran('git').filter((l) => / apply /.test(l)).length, 1, show(r));
  assert.ok(r.stderr.includes(`/scripts/patches/${GOTRUE_PATCH}`), `stderr must name the patch\n${show(r)}`);
  assert.deepEqual(r.ran('go'), [], 'go must not run without the patch');
  noBuildOutput(ctx);
  assert.deepEqual(r.tmpLeft, [], 'WORK temp dir was not cleaned up');
});

test('GoTrue: MINGW stops when git apply fails, with no build and no gotrue.exe', () => {
  const ctx = winGoTrueCtx();
  const r = run(ctx, {
    ...MINGW,
    env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_FILE_KIND: PE, STUB_GIT_APPLY_FAIL: '1' },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /patch failed/, show(r));
  assert.deepEqual(r.ran('go'), []);
  assert.deepEqual(r.ran('notices'), [], 'the script must stop at the failed apply');
  noBuildOutput(ctx);
  assertOnlyDestWritten(r);
});

test('GoTrue: MINGW go build failure leaves no partial gotrue.exe in DEST', () => {
  const ctx = winGoTrueCtx();
  const r = run(ctx, { ...MINGW, env: { STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_FILE_KIND: PE, STUB_GO_PARTIAL: '1' } });
  assert.notEqual(r.status, 0, show(r));
  assert.equal(r.ran('go').length, 1, show(r));
  noBuildOutput(ctx);
  assertOnlyDestWritten(r);
});

test('GoTrue: a stale gotrue.exe kept by a failed build is not accepted as cached next run', () => {
  const ctx = winGoTrueCtx();
  const stale = path.join(ctx.dest, 'gotrue.exe');
  writeFile(stale, SHEBANG_BIN('stale'));
  // First run: `file` says Mach-O, so the cache is rejected, and the build fails.
  const first = run(ctx, { ...MINGW, env: { STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_GO_PARTIAL: '1' } });
  assert.notEqual(first.status, 0, show(first));
  assert.equal(first.ran('go').length, 1, show(first));
  // The failed build must not have replaced the old file with its partial output.
  assert.equal(fs.readFileSync(stale, 'utf8'), SHEBANG_BIN('stale'));
  // Second run: the leftover still is not PE32+, so it is rebuilt, not skipped.
  const second = run(ctx, { ...MINGW, env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT } });
  assert.equal(second.ran('go').length, 1, `leftover must trigger a rebuild\n${show(second)}`);
});

test('GoTrue: MINGW without Go fails with the Windows install hint before cloning', () => {
  const ctx = winGoTrueCtx();
  const r = run(ctx, { ...MINGW, omit: ['go'], env: { STUB_GIT_HEAD: GOTRUE_COMMIT, STUB_FILE_KIND: PE } });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /Go toolchain required \(winget install GoLang\.Go, or https:\/\/go\.dev\/dl\)/, show(r));
  assert.doesNotMatch(r.stderr, /brew/);
  assert.deepEqual(r.ran('git'), [], 'no clone without a toolchain');
  noBuildOutput(ctx);
  assertOnlyDestWritten(r);
});

test('GoTrue: Darwin without Go fails with the brew hint', () => {
  const ctx = mkRoot();
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  const r = run(ctx, { os: 'Darwin', arch: 'arm64', omit: ['go'], env: { STUB_GIT_HEAD: GOTRUE_COMMIT } });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /Go toolchain required \(brew install go\)/, show(r));
  assert.deepEqual(r.ran('git'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue')), false);
});

test('GoTrue: Darwin builds without the Windows patch file present and never applies it', () => {
  const ctx = mkRoot();
  fs.rmSync(path.join(ctx.desktop, 'scripts', 'patches', GOTRUE_PATCH));
  writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  const r = run(ctx, { os: 'Darwin', arch: 'arm64', env: { STUB_GO_OK: '1', STUB_GIT_HEAD: GOTRUE_COMMIT } });
  assert.equal(r.status, 0, show(r));
  assert.deepEqual(r.ran('git').filter((l) => /\bapply\b|\.patch\b/.test(l)), []);
  assert.equal(r.ran('go').length, 1);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue')));
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue.exe')), false);
});

// ---- Linux x64 --------------------------------------------------------------

const LINUX = { os: 'Linux', arch: 'x86_64' };
const ELF = 'ELF 64-bit LSB executable, x86-64, version 1 (SYSV), statically linked';

// Real archives so the script's own tar runs against them.
function buildTar(root, name, files, flags) {
  const src = path.join(root, 'fixtures', `src-${name}`);
  for (const [rel, body] of Object.entries(files)) writeFile(path.join(src, rel), body);
  const out = path.join(root, 'fixtures', name);
  const r = spawnSync(BASH, ['-c', 'cd "$1" && /usr/bin/tar "$4" "$2" -C "$3" .', '_',
    fwd(path.join(root, 'fixtures')), name, path.basename(src), flags]);
  assert.equal(r.status, 0, `fixture tar failed: ${r.stderr}`);
  return out;
}
const postgrestXz = (root) => buildTar(root, 'postgrest.tar.xz', { postgrest: SHEBANG_BIN('postgrest linux') }, '-cJf');
// The real asset holds `auth` (the ELF), `gotrue` as a symlink to it, and
// migrations/. A tar entry is written by hand so the symlink exists on any
// host, including Windows where `ln -s` would copy.
function tarEntry(name, { type = '0', body = '', link = '', mode = 0o755 }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write(mode.toString(8).padStart(7, '0') + '\0', 100);
  h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(type, 156); h.write(link, 157, 100, 'utf8');
  h.write('ustar\0' + '00', 257);
  let sum = 0; for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const data = Buffer.from(body);
  return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
function gotrueTgz(root) {
  const tar = Buffer.concat([
    tarEntry('auth', { body: SHEBANG_BIN('gotrue linux') }),
    tarEntry('gotrue', { type: '2', link: 'auth' }),
    tarEntry('migrations/', { type: '5', mode: 0o755 }),
    tarEntry('migrations/1.sql', { body: 'select 1;\n', mode: 0o644 }),
    Buffer.alloc(1024),
  ]);
  const out = path.join(root, 'fixtures', 'auth.tar.gz');
  fs.writeFileSync(out, zlib.gzipSync(tar));
  return out;
}

function linuxCached(ctx, { postgres = true, postgrest = true, gotrue = true } = {}) {
  if (postgres) writeFile(path.join(ctx.dest, 'pg', 'bin', 'postgres'), SHEBANG_BIN('postgres cached'));
  if (postgrest) writeFile(path.join(ctx.dest, 'postgrest'), SHEBANG_BIN('postgrest cached'));
  if (gotrue) writeFile(path.join(ctx.dest, 'gotrue'), SHEBANG_BIN('gotrue cached'));
}

const assertNoGoOrPatch = (r) => {
  assert.deepEqual(r.ran('go'), [], 'no Go on Linux');
  assert.deepEqual(r.ran('git'), [], 'no git clone or apply on Linux');
  assert.deepEqual(r.ran('relocate'), [], 'no macOS relocation');
  assert.deepEqual(r.ran('closure'), [], 'no Windows DLL closure');
};

test('Linux: arm pins a sha512, two sha256 and the static ELF assets', () => {
  assert.match(LINUX_PINS.pgSha512 ?? '', /^[A-Za-z0-9+/]{86}==$/);
  assert.notEqual(LINUX_PINS.pgSha512, DARWIN_PINS.pgSha512);
  assert.match(LINUX_PINS.pgrstSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.match(GOTRUE_ASSET_SHA256 ?? '', /^[0-9a-f]{64}$/);
  assert.equal(LINUX_PINS.pgrstAsset, 'postgrest-$POSTGREST_VERSION-linux-static-x86-64.tar.xz');
  assert.match(SCRIPT_TEXT, /GOTRUE_ASSET="auth-\$GOTRUE_VERSION-x86\.tar\.gz"/);
});

test('Linux: verified artifacts fetch Postgres, PostgREST and GoTrue with no Go, git or patch', () => {
  const ctx = mkRoot();
  const r = run(ctx, {
    ...LINUX, pins: LINUX_PINS,
    env: {
      STUB_HASH_PASS: 'sha512 sha256 gotrue', STUB_FILE_KIND: ELF,
      STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'mac', exe: '' })),
      STUB_CURL_FILE: fwd(postgrestXz(ctx.root)), STUB_CURL_AUTH_FILE: fwd(gotrueTgz(ctx.root)),
    },
  });
  assert.equal(r.status, 0, show(r));
  assert.match(r.ran('npm')[0], /^npm pack @embedded-postgres\/linux-x64@17\.10\.0-beta\.17 /);
  assert.deepEqual(r.ran('python3'), ['python3 - local-stack/bin/pg']);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'pg', 'share', 'postgresql', 'extension', 'pgcrypto.control')));
  const urls = r.ran('curl').map((l) => l.split(' ').pop());
  assert.deepEqual(urls, [
    'https://github.com/PostgREST/postgrest/releases/download/v14.12/postgrest-v14.12-linux-static-x86-64.tar.xz',
    'https://github.com/supabase/auth/releases/download/v2.189.0/auth-v2.189.0-x86.tar.gz',
  ]);
  assert.equal(r.ran('node -e:sha256').length, 2);
  assert.ok(fs.existsSync(path.join(ctx.dest, 'postgrest')));
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue')));
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue.exe')), false);
  assert.equal(fs.lstatSync(path.join(ctx.dest, 'gotrue')).isSymbolicLink(), false, 'gotrue must be the real binary, not a link');
  assert.equal(fs.readFileSync(path.join(ctx.dest, 'gotrue'), 'utf8'), SHEBANG_BIN('gotrue linux'));
  assert.ok(fs.existsSync(path.join(ctx.dest, 'gotrue-migrations', '1.sql')));
  assert.equal(fs.existsSync(path.join(ctx.dest, 'auth')), false, 'only gotrue and migrations are kept');
  assert.ok(r.ran('file').some((l) => l.endsWith('/gotrue')), 'post-fetch ELF check');
  assertNoGoOrPatch(r);
  assertOnlyDestWritten(r);
});

test('Linux: a tampered Postgres tgz exits before unpacking', () => {
  const ctx = mkRoot();
  const r = run(ctx, { ...LINUX, env: { STUB_NPM_TGZ: fwd(buildPgTgz(ctx.root, { layout: 'mac', exe: '' })) } });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /Postgres tarball sha512 mismatch/, show(r));
  assert.deepEqual(r.ran('tar'), []);
  assert.deepEqual(r.ran('python3'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'pg')), false);
});

test('Linux: a tampered PostgREST archive exits non-zero with no binary', () => {
  const ctx = mkRoot();
  linuxCached(ctx, { postgrest: false });
  const r = run(ctx, { ...LINUX, env: { STUB_FILE_KIND: ELF, STUB_CURL_FILE: fwd(fixtureBlob(ctx.root, 'bad.tar.xz')) } });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /PostgREST asset sha256 mismatch/, show(r));
  assert.deepEqual(r.ran('tar'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'postgrest')), false);
});

test('Linux: a tampered GoTrue archive exits non-zero before unpacking', () => {
  const ctx = mkRoot();
  linuxCached(ctx, { gotrue: false });
  const r = run(ctx, {
    ...LINUX, pins: LINUX_PINS,
    env: { STUB_HASH_PASS: 'sha256', STUB_FILE_KIND: ELF,
      STUB_CURL_AUTH_FILE: fwd(fixtureBlob(ctx.root, 'bad-auth.tar.gz')) },
  });
  assert.notEqual(r.status, 0, show(r));
  assert.match(r.stderr, /GoTrue asset sha256 mismatch/, show(r));
  assert.deepEqual(r.ran('tar'), []);
  assert.equal(fs.existsSync(path.join(ctx.dest, 'gotrue')), false);
  assertNoGoOrPatch(r);
});

test('Linux: a cached ELF gotrue is kept and nothing is downloaded', () => {
  const ctx = mkRoot();
  linuxCached(ctx);
  const r = run(ctx, { ...LINUX, env: { STUB_FILE_KIND: ELF } });
  assert.equal(r.status, 0, show(r));
  assert.deepEqual(r.ran('curl'), []);
  assert.deepEqual(r.ran('npm'), []);
  assertNoGoOrPatch(r);
});

test('Linux: a cached gotrue that is not ELF x86-64 is fetched again, and the post-fetch check rejects a wrong binary', () => {
  const ctx = mkRoot();
  linuxCached(ctx);
  const r = run(ctx, {
    ...LINUX, pins: LINUX_PINS,
    env: { STUB_HASH_PASS: 'sha256 gotrue', STUB_FILE_KIND: 'Mach-O 64-bit executable arm64',
      STUB_CURL_FILE: fwd(postgrestXz(ctx.root)), STUB_CURL_AUTH_FILE: fwd(gotrueTgz(ctx.root)) },
  });
  assert.notEqual(r.status, 0, 'a non-ELF binary must fail the post-fetch check');
  assert.ok(r.ran('curl').some((l) => l.endsWith('/auth-v2.189.0-x86.tar.gz')), 'cached non-ELF must trigger a fetch');
  assertNoGoOrPatch(r);
});

// ---- the omit helper itself --------------------------------------------------

test('pathWithout keeps a directory\'s other tools and hides only the omitted command', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'path-without-'));
  roots.push(root);
  const sys = path.join(root, 'usr-bin');
  const other = path.join(root, 'other');
  for (const f of ['go', 'cp', 'tar']) writeFile(path.join(sys, f), '#!/bin/sh\n');
  writeFile(path.join(other, 'ls'), '#!/bin/sh\n');
  try {
    fs.symlinkSync(path.join(sys, 'cp'), path.join(root, 'probe'));
  } catch {
    t.skip('symlinks are not available on this host');
    return;
  }
  const out = pathWithout([sys, other].join(path.delimiter), ['go'], path.join(root, 'mirrors')).split(path.delimiter);
  assert.equal(out.length, 2);
  assert.equal(out[1], other, 'a directory without the command is untouched');
  assert.deepEqual(fs.readdirSync(out[0]).sort(), ['cp', 'tar']);
  assert.equal(fs.realpathSync(path.join(out[0], 'cp')), fs.realpathSync(path.join(sys, 'cp')));
});
