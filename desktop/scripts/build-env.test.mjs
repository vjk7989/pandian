// Runs scripts/build-env.sh (the env passed to the frontend build's `env -i`)
// in isolation, with a stub `uname`, and prints the environment `env -i`
// would hand the child. No build runs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD_ENV = path.join(HERE, 'build-env.sh').replaceAll('\\', '/');
const GIT_USR_BIN = process.platform === 'win32'
  ? [process.env.ProgramW6432, process.env.ProgramFiles, 'C:/Program Files']
    .filter(Boolean).map((d) => `${d.replaceAll('\\', '/')}/Git/usr/bin`)
    .find((d) => fs.existsSync(`${d}/bash.exe`))
  : undefined;
const BASH = GIT_USR_BIN ? `${GIT_USR_BIN}/bash.exe` : 'bash';

const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function childEnv(unameS, parent) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-env-test-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'uname'), `#!/usr/bin/env bash\necho "${unameS}"\n`, { mode: 0o755 });
  const PATH = [root.replaceAll('\\', '/'), ...(GIT_USR_BIN ? [GIT_USR_BIN] : []), process.env.PATH ?? process.env.Path].join(path.delimiter);
  const r = spawnSync(BASH, ['-c', `. "${BUILD_ENV}" && env -i "\${BUILD_ENV[@]}" env`], {
    env: { PATH, HOME: '/home/builder', ...parent }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const out = new Map();
  for (const l of r.stdout.split(/\r?\n/).filter(Boolean)) {
    const i = l.indexOf('=');
    out.set(l.slice(0, i).toUpperCase(), l.slice(i + 1));
  }
  return out;
}

const SECRETS = { ANTHROPIC_API_KEY: 'sk-secret', SENTRY_AUTH_TOKEN: 'tok', NEXT_PUBLIC_X: 'y' };

test('Darwin: only PATH, HOME and TMPDIR reach the build, never secrets', () => {
  const e = childEnv('Darwin', { TMPDIR: '/var/tmp-x', ...SECRETS, APPDATA: 'leak', USERPROFILE: 'leak' });
  assert.equal(e.get('HOME'), '/home/builder');
  assert.equal(e.get('TMPDIR'), '/var/tmp-x');
  assert.ok(e.has('PATH'));
  for (const k of [...Object.keys(SECRETS), 'APPDATA', 'USERPROFILE']) assert.equal(e.has(k), false, k);
  // Windows hosts' MSYS runtime may add its own SYSTEMROOT/WINDIR; nothing else.
  const extra = [...e.keys()].filter((k) => !['PATH', 'HOME', 'TMPDIR', 'SYSTEMROOT', 'WINDIR'].includes(k));
  assert.deepEqual(extra, []);
});

test('Darwin: TMPDIR defaults to /tmp', () => {
  assert.equal(childEnv('Darwin', {}).get('TMPDIR'), '/tmp');
});

test('MINGW: the Windows session variables that are set pass through, others do not', () => {
  // Plain tokens, not paths: MSYS rewrites path-looking values on a Windows host.
  const win = Object.fromEntries(['SystemRoot', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP',
    'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramData', 'HOMEDRIVE', 'HOMEPATH'].map((k) => [k, `v-${k}`]));
  const e = childEnv('MINGW64_NT-10.0-26100', { ...win, ...SECRETS });
  // A Windows host's MSYS runtime injects or path-converts these itself, so
  // only their presence is checked there.
  const msys = ['SystemRoot', 'WINDIR', 'ProgramFiles', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH'];
  for (const [k, v] of Object.entries(win)) {
    if (msys.includes(k)) assert.ok(e.has(k.toUpperCase()), k);
    else assert.equal(e.get(k.toUpperCase()), v, k);
  }
  assert.ok(e.has('PATH') && e.has('HOME'));
  for (const k of Object.keys(SECRETS)) assert.equal(e.has(k), false, k);
});

test('MINGW: a Windows variable that is unset is not invented', () => {
  const e = childEnv('MSYS_NT-10.0', { USERPROFILE: 'v-user' });
  assert.equal(e.get('USERPROFILE'), 'v-user');
  for (const k of ['APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES']) assert.equal(e.has(k), false, k);
});
