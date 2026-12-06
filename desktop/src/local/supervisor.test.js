const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  assertBackendNodeSupported,
  hasExited,
  startLocalStack,
  stopLocalStack,
  localStackActive,
} = require("./supervisor");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The stop loop and the boot-time crash detector both ask "is this child
// gone?". A process killed by a signal never gets an exit CODE — Node reports
// exitCode === null and signalCode === "SIGTERM" — which is exactly how
// PostgREST leaves on every quit. Reading exitCode alone therefore answered
// "still running" for a dead process, and Cmd+Q sat through the whole 10 s
// deadline.
test("hasExited is true for a child killed by a signal, not only for a clean exit code", async () => {
  const killed = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  const clean = spawn(process.execPath, ["-e", "process.exit(3)"]);
  assert.equal(hasExited(killed), false, "a running child has not exited");
  killed.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while ((!hasExited(killed) || !hasExited(clean)) && Date.now() < deadline) await sleep(20);
  assert.equal(killed.exitCode, null, "signal death carries no exit code (the trap)");
  assert.equal(killed.signalCode, "SIGTERM");
  assert.equal(hasExited(killed), true);
  assert.equal(clean.exitCode, 3);
  assert.equal(hasExited(clean), true);
});

// Cmd+Q during the first-run boot used to find localStackRunning() false and
// skip the stop, orphaning postgres/gotrue on the fixed ports. The quit path
// must see a booting stack as active, and a stop must end the boot without
// it spawning anything more.
test("a stop during boot ends the boot and leaves nothing running", {
  skip: process.platform === "win32" && "the bundled Postgres fixture needs a POSIX executable",
}, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pandian-supervisor-"));
  const pgBin = path.join(tmp, "resources", "local-stack", "bin", "pg", "bin");
  fs.mkdirSync(pgBin, { recursive: true });
  // A "postgres" that never becomes reachable, so the boot stays in waitFor.
  fs.writeFileSync(path.join(pgBin, "postgres"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const userData = path.join(tmp, "userData");
  fs.mkdirSync(path.join(userData, "local", "pgdata"), { recursive: true });
  fs.writeFileSync(path.join(userData, "local", "pgdata", "PG_VERSION"), "16\n");

  const originalResources = process.resourcesPath;
  const originalUserDataDir = process.env.PANDIAN_USER_DATA_DIR;
  process.resourcesPath = path.join(tmp, "resources");
  // The isolated-profile contract: dataPaths keeps everything under userData/local
  // on every OS (Linux and Windows would otherwise use XDG / LOCALAPPDATA).
  process.env.PANDIAN_USER_DATA_DIR = userData;
  t.after(() => {
    process.resourcesPath = originalResources;
    if (originalUserDataDir === undefined) delete process.env.PANDIAN_USER_DATA_DIR;
    else process.env.PANDIAN_USER_DATA_DIR = originalUserDataDir;
  });
  const app = { isPackaged: true, getPath: () => userData };

  const statuses = [];
  const booting = startLocalStack(app, (msg) => statuses.push(msg));
  const deadline = Date.now() + 5_000;
  while (!statuses.includes("Starting database…") && Date.now() < deadline) await sleep(20);
  assert.equal(localStackActive(), true, "a booting stack must count as active");

  await stopLocalStack();
  await assert.rejects(booting, /stopped during boot/);
  assert.equal(localStackActive(), false);
  assert.ok(!statuses.includes("Starting auth…"), "no service starts after the stop");
});

// The backend runs on Electron's bundled Node. A Node below the backend's
// engines floor crashed it at boot inside undici (PANDIAN-BACKEND-3R), so the
// supervisor refuses to start the stack on one, naming the cause.
test("refuses to start the backend on an Electron whose Node is below the backend's engines floor", () => {
  const backendDir = path.resolve(__dirname, "../../../backend");
  const fakeNode = (version) => ({
    NODE_OPTIONS: `--import="data:text/javascript,Object.defineProperty(process,'versions',{value:{...process.versions,node:'${version}'}})"`,
  });
  assert.throws(
    () => assertBackendNodeSupported(backendDir, fakeNode("22.14.0")),
    /Electron's Node\. Pandian's backend needs Node >=22\.19\.0 .* this is Node 22\.14\.0/,
  );
  assert.doesNotThrow(() => assertBackendNodeSupported(backendDir, fakeNode("22.22.0")));
  // The Node this test runs on (the same floor applies to it).
  assert.doesNotThrow(() => assertBackendNodeSupported(backendDir));
});

test("findSoffice looks in the platform's LibreOffice locations", () => {
  const { findSoffice } = require("./supervisor");
  const env = { ProgramFiles: "C:/Program Files", "ProgramFiles(x86)": "C:/Program Files (x86)" };
  const only = (target) => (p) => p === target;
  const x86 = path.win32.join("C:/Program Files (x86)", "LibreOffice", "program", "soffice.exe");
  assert.equal(findSoffice("win32", env, only(x86)), x86);
  assert.equal(findSoffice("win32", {}, () => true), null, "no Program Files variables, nothing to check");
  assert.equal(findSoffice("win32", env, () => false), null);
  for (const p of ["/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/lib/libreoffice/program/soffice"]) {
    assert.equal(findSoffice("linux", {}, only(p)), p);
  }
  const mac = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
  assert.equal(findSoffice("darwin", {}, only(mac)), mac);
  assert.equal(findSoffice("darwin", {}, only("/usr/bin/soffice")), null, "macOS ignores Linux paths");
});

test("logBootFailure appends the stack to boot.log and masks per-install secrets", () => {
  const { logBootFailure } = require("./supervisor");
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "pandian-bootlog-"));
  const secrets = { dbPassword: "p@ss/word-secret-1", jwtSecret: "jwt-secret-value-2" };
  const err = new Error(`connect postgres://u:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1 failed; ${secrets.jwtSecret}`);
  logBootFailure({ logs }, err, secrets, new Date("2026-12-06T10:00:00Z"));
  logBootFailure({ logs }, "plain string failure", secrets);
  const text = fs.readFileSync(path.join(logs, "boot.log"), "utf8");
  assert.match(text, /^2026-12-06T10:00:00.000Z local stack failed to boot/);
  assert.match(text, /connect postgres:\/\/u:\[redacted\]@127\.0\.0\.1 failed; \[redacted\]/);
  assert.match(text, /at /, "the stack is included");
  assert.match(text, /plain string failure/);
  assert.ok(!text.includes(secrets.jwtSecret) && !text.includes(secrets.dbPassword) && !text.includes(encodeURIComponent(secrets.dbPassword)));
  assert.doesNotThrow(() => logBootFailure({ logs: path.join(logs, "missing") }, err, secrets), "logging never throws");
  fs.rmSync(logs, { recursive: true, force: true });
});

test("PostgREST gets LC_ALL=C on Windows only, and localEnvironment keeps it", () => {
  const { postgrestEnv } = require("./supervisor");
  const { localEnvironment } = require("./environment");
  const secrets = { dbPassword: "pw", jwtSecret: "jwt" };
  assert.equal(postgrestEnv(secrets, "win32").LC_ALL, "C");
  assert.equal(localEnvironment(postgrestEnv(secrets, "win32"), {}, "win32").LC_ALL, "C");
  for (const platform of ["darwin", "linux"]) {
    assert.equal("LC_ALL" in postgrestEnv(secrets, platform), false);
  }
  assert.equal(postgrestEnv(secrets, "win32").PGRST_DB_SCHEMAS, "public");
});
