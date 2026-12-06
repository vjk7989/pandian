// Runs scripts/stage-local-stack.sh in a temp repo with stub `uname` and `node`.
// The node stub records its arguments and stops the script at the first step
// after the per-OS native-binary step, so nothing is staged.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'stage-local-stack.sh');
const GIT_USR_BIN = process.platform === 'win32'
  ? [process.env.ProgramW6432, process.env.ProgramFiles, 'C:/Program Files']
    .filter(Boolean).map((d) => `${d.replaceAll('\\', '/')}/Git/usr/bin`)
    .find((d) => fs.existsSync(`${d}/bash.exe`))
  : undefined;
const BASH = GIT_USR_BIN ? `${GIT_USR_BIN}/bash.exe` : 'bash';
const fwd = (p) => p.replaceAll('\\', '/');

const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function stage(unameS, { postgres = 'postgres', stop = 'stage-source-notices.mjs', musl = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-test-'));
  roots.push(root);
  const put = (rel, body = '#!/bin/sh'+String.fromCharCode(10), mode = 0o755) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body, { mode });
  };
  fs.mkdirSync(path.join(root, 'desktop', 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'desktop', 'scripts', 'stage-local-stack.sh'));
  put(`desktop/local-stack/bin/pg/bin/${postgres}`);
  put('backend/dist/index.js');
  put('backend/dist/workflow-catalog/catalog.json');
  put('frontend/.next/standalone/frontend/server.js');
  // Inputs the later copy steps need when the run is not stopped early.
  for (const f of ['package.json', 'package-lock.json', 'schema.sql', 'scripts/check-node-version.cjs', 'migrations/1.sql']) put(`backend/${f}`, '{}');
  put('frontend/.next/standalone/frontend/node_modules/x/index.js', '');
  const log = path.join(root, 'node.log');
  fs.writeFileSync(log, '');
  put('stubs/uname', `#!/usr/bin/env bash\necho "${unameS}"\n`);
  put('stubs/node', `#!/usr/bin/env bash\necho "node $*" >> "${fwd(log)}"\ncase "$1" in *${stop}) exit 99 ;; -p) echo ;; esac\n`);
  // `npm ci` in the staged backend installs, among others, the musl natives.
  const installed = musl
    ? ['@napi-rs/canvas-linux-x64-gnu', '@napi-rs/canvas-linux-x64-musl', '@img/sharp-linux-x64', '@img/sharp-linuxmusl-x64', 'foo-musl', 'musl-free', '@s/foo-musleabihf']
    : [];
  put('stubs/npm', `#!/usr/bin/env bash\nif [ "$1" = ci ]; then mkdir -p node_modules ${installed.map((d) => `node_modules/${d}`).join(' ')}; fi\n`);
  const PATH = [fwd(path.join(root, 'stubs')), ...(GIT_USR_BIN ? [GIT_USR_BIN] : []), process.env.PATH ?? process.env.Path].join(path.delimiter);
  const r = spawnSync(BASH, [fwd(path.join(root, 'desktop', 'scripts', 'stage-local-stack.sh'))], {
    cwd: root, env: { PATH, HOME: fwd(root) }, encoding: 'utf8',
  });
  assert.ifError(r.error);
  const modules = path.join(root, 'desktop', 'local-stack', 'app', 'backend', 'node_modules');
  const left = fs.existsSync(modules)
    ? fs.readdirSync(modules).flatMap((n) => (n.startsWith('@') ? fs.readdirSync(path.join(modules, n)).map((m) => `${n}/${m}`) : [n])).sort()
    : [];
  return { status: r.status, stderr: r.stderr, stdout: r.stdout, left, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

const native = (calls) => calls.filter((c) => /relocate-postgrest|win-dll-closure/.test(c));

test('Darwin relocates PostgREST', () => {
  const r = stage('Darwin');
  assert.deepEqual(native(r.calls), ['node desktop/scripts/relocate-postgrest.mjs desktop/local-stack/bin']);
  assert.equal(r.status, 99, 'the stub stops the script after the native step');
});

test('Linux runs no relocation and no closure', () => {
  const r = stage('Linux');
  assert.deepEqual(native(r.calls), []);
  assert.equal(r.status, 99, `staging must continue past the native step: ${r.stderr}`);
});

test('MINGW audits the DLL closure and looks for postgres.exe', () => {
  const r = stage('MINGW64_NT-10.0-26100', { postgres: 'postgres.exe' });
  assert.deepEqual(native(r.calls), ['node desktop/scripts/win-dll-closure.mjs desktop/local-stack/bin']);
  assert.equal(r.status, 99);
});

test('an unsupported OS fails clearly before staging anything', () => {
  const r = stage('FreeBSD');
  assert.notEqual(r.status, 0);
  assert.notEqual(r.status, 99);
  assert.match(r.stderr, /Unsupported platform FreeBSD/);
  assert.deepEqual(native(r.calls), []);
});

test('Linux drops the musl-only native packages from the staged backend and keeps the gnu ones', () => {
  const r = stage('Linux', { stop: 'never-matches', musl: true });
  assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
  assert.deepEqual(r.left, ['@img/sharp-linux-x64', '@napi-rs/canvas-linux-x64-gnu', 'musl-free']);
  assert.match(r.stdout, /removing @napi-rs\/canvas-linux-x64-musl/);
  assert.match(r.stdout, /removing foo-musl/);
});

test('macOS and Windows leave every native package alone', () => {
  for (const [os_, exe] of [['Darwin', 'postgres'], ['MINGW64_NT-10.0-26100', 'postgres.exe']]) {
    const r = stage(os_, { postgres: exe, stop: 'never-matches', musl: true });
    assert.equal(r.status, 0, `${os_}: ${r.stderr}${r.stdout}`);
    assert.equal(r.left.length, 7, `${os_}: ${r.left}`);
  }
});
