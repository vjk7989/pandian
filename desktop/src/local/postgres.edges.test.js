// Edge cases for the Postgres lifecycle module (postgres.js). Pure cases inject
// the platform and the process runner; real-binary cases run only on win32 with
// PANDIAN_PG_BIN set, each in its own temp dir on its own free port.
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const postgres = require("./postgres");
const { PORTS, pgExe } = require("./config");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const PLATFORMS = ["win32", "linux", "darwin"];
const SPACED = path.join("C:", "Users", "Jane Doe", "AppData", "Pandian Local", "pgdata");
const UNICODE = path.join("C:", "Users", "Zoë Ñúñez", "AppData", "பாண்டியன்", "pgdata");

// --- argument building -------------------------------------------------------

test("initdb args keep pgdata and pwfile as single argv elements on every platform", () => {
  for (const platform of PLATFORMS) {
    for (const pgdata of [SPACED, UNICODE]) {
      const pwfile = path.join(path.dirname(pgdata), ".pgpw");
      const args = postgres.initdbArgs({ pgdata, pwfile, platform });
      assert.equal(args[args.indexOf("-D") + 1], pgdata, `${platform}: -D value is one element`);
      assert.ok(args.includes(`--pwfile=${pwfile}`), `${platform}: pwfile is one element`);
      assert.ok(args.every((a) => !a.startsWith('"') && !a.endsWith('"')), `${platform}: no shell quoting`);
      const locale = args.filter((a) => a.includes("locale"));
      assert.deepEqual(locale, platform === "darwin" ? []
        : ["--locale-provider=builtin", "--builtin-locale=C.UTF-8"], platform);
    }
  }
});

test("pg_ctl start/stop/status args keep a spaced or non-ASCII pgdata in one element", () => {
  for (const pgdata of [SPACED, UNICODE]) {
    const logFile = path.join(path.dirname(pgdata), "logs dir", "postgres.log");
    const start = postgres.ctlStartArgs({ pgdata, logFile, port: 42810 });
    assert.equal(start[start.indexOf("-D") + 1], pgdata);
    assert.equal(start[start.indexOf("-l") + 1], logFile);
    assert.equal(start.length, 8, "no extra elements from splitting the path");
    assert.equal(start[7], '-p 42810 -c listen_addresses=127.0.0.1 -k ""');
    assert.deepEqual(postgres.ctlStopArgs(pgdata), ["stop", "-D", pgdata, "-m", "fast", "-w"]);
    assert.deepEqual(postgres.ctlStatusArgs(pgdata), ["status", "-D", pgdata]);
  }
});

test("the port defaults to the configured PORTS.postgres on every start path", () => {
  assert.equal(PORTS.postgres, 42810);
  assert.deepEqual(postgres.serverOptions(), ["-p", String(PORTS.postgres), "-c", "listen_addresses=127.0.0.1", "-k", ""]);
  for (const platform of ["linux", "darwin"]) {
    const spawned = [];
    postgres.start({ pgBin: "B", pgdata: SPACED, logsDir: "L", platform, spawnService: (...a) => spawned.push(a) });
    const args = spawned[0][2];
    assert.equal(args[args.indexOf("-p") + 1], String(PORTS.postgres), platform);
    assert.equal(args[args.indexOf("-D") + 1], SPACED, `${platform}: -D is one element`);
    assert.deepEqual(args.slice(-2), ["-k", ""], `${platform}: empty socket dir`);
    assert.equal(spawned[0][1], path.join("B", "postgres"), `${platform}: no .exe`);
  }
  const runs = [];
  postgres.start({ pgBin: "B", pgdata: UNICODE, logsDir: "L", platform: "win32",
    run: (bin, args, opts) => { runs.push({ bin, args, opts }); return { status: 0 }; } });
  assert.equal(runs[0].bin, path.join("B", "pg_ctl.exe"));
  assert.equal(runs[0].args[runs[0].args.indexOf("-D") + 1], UNICODE);
  assert.match(runs[0].args.at(-1), new RegExp(`^-p ${PORTS.postgres} `));
  assert.equal(runs[0].opts.stdio, "ignore", "the detached server must not hold a pipe we wait on");
  assert.equal(runs[0].opts.shell, undefined, "never run through a shell");
});

test("a custom port reaches both the POSIX argv and the pg_ctl -o string", () => {
  const spawned = [];
  postgres.start({ pgBin: "B", pgdata: "D", logsDir: "L", port: 55001, platform: "linux", spawnService: (...a) => spawned.push(a) });
  assert.deepEqual(spawned[0][2].slice(2, 4), ["-p", "55001"]);
  const runs = [];
  postgres.start({ pgBin: "B", pgdata: "D", logsDir: "L", port: 55001, platform: "win32", run: (b, a) => { runs.push(a); return { status: 0 }; } });
  assert.equal(runs[0].at(-1), '-p 55001 -c listen_addresses=127.0.0.1 -k ""');
});

// --- stale pid handling ------------------------------------------------------

function pgdataWithPid(contents) {
  const pgdata = tmp("pandian-edge-pid-");
  if (contents !== undefined) fs.writeFileSync(path.join(pgdata, "postmaster.pid"), contents);
  return pgdata;
}
const pidExists = (pgdata) => fs.existsSync(path.join(pgdata, "postmaster.pid"));
const neverRun = () => { throw new Error("must not run pg_ctl"); };

test("POSIX prepareStart: no pid file does nothing and runs nothing", () => {
  const pgdata = pgdataWithPid();
  try {
    for (const platform of ["linux", "darwin"]) {
      assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform, run: neverRun }), "none");
    }
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

test("POSIX prepareStart: a pid file with garbage contents is removed", () => {
  const pgdata = pgdataWithPid("not-a-pid\n/some/dir\n");
  try {
    assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "linux", run: neverRun }), "remove");
    assert.ok(!pidExists(pgdata));
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

test("POSIX prepareStart: a pid of a dead process is removed", () => {
  const pgdata = pgdataWithPid(`${deadPid()}\n${"x"}\n`);
  try {
    assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "darwin", run: neverRun }), "remove");
    assert.ok(!pidExists(pgdata));
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

test("POSIX prepareStart: a live pid (process.kill(pid, 0)) is kept for postgres to refuse", () => {
  const pgdata = pgdataWithPid(`${process.pid}\n`);
  try {
    assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "linux", run: neverRun }), "keep");
    assert.ok(pidExists(pgdata), "a live owner's pid file is not touched");
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

test("POSIX prepareStart: an empty pid file is stale and removed", () => {
  const pgdata = pgdataWithPid("");
  try {
    assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "linux", run: neverRun }), "remove");
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

test("win32 prepareStart: pg_ctl status 0 stops, 3/4 remove, anything else throws and deletes nothing", () => {
  // pg_ctl status: 0 = running, 3 = not running, 4 = no accessible data dir;
  // null = pg_ctl itself could not be spawned.
  const cases = [[0, "stop"], [3, "remove"], [4, "remove"], [1, "throw"], [null, "throw"]];
  for (const [status, expected] of cases) {
    const pgdata = pgdataWithPid("garbage");
    const calls = [];
    const run = (bin, args) => { calls.push(args[0]); return { status: args[0] === "status" ? status : 0 }; };
    try {
      if (expected === "throw") {
        assert.throws(() => postgres.prepareStart({ pgBin: "B", pgdata, platform: "win32", run }),
          new RegExp(`pg_ctl.*${status}`), `status ${status}`);
      } else {
        assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "win32", run }), expected, `status ${status}`);
      }
      assert.deepEqual(calls, expected === "stop" ? ["status", "stop"] : ["status"], `status ${status}`);
      assert.equal(pidExists(pgdata), expected === "stop" || expected === "throw", `status ${status}: pid file`);
    } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
  }
});

test("win32 prepareStart: no pid file never calls pg_ctl", () => {
  const pgdata = pgdataWithPid();
  try {
    assert.equal(postgres.prepareStart({ pgBin: "B", pgdata, platform: "win32", run: neverRun }), "none");
  } finally { fs.rmSync(pgdata, { recursive: true, force: true }); }
});

// --- initdb pwfile -----------------------------------------------------------

test("initdb: the pwfile holds the password, is 0o600 while initdb runs, and is removed", () => {
  const root = tmp("pandian-edge-init-");
  const pgdata = path.join(root, "pgdata");
  const seen = [];
  const run = (bin, args) => {
    const pw = args.find((a) => a.startsWith("--pwfile=")).slice("--pwfile=".length);
    seen.push({ bin, content: fs.readFileSync(pw, "utf8"), mode: fs.statSync(pw).mode & 0o777 });
    return { status: 0 };
  };
  try {
    postgres.initdbIfNeeded({ pgBin: "B", pgdata, root, password: "s3cret", platform: "linux", run });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].bin, path.join("B", "initdb"));
    assert.equal(seen[0].content, "s3cret\n");
    if (process.platform !== "win32") assert.equal(seen[0].mode, 0o600);
    assert.ok(!fs.existsSync(path.join(root, ".pgpw")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("initdb: the pwfile is removed when initdb exits non-zero, and stderr is surfaced", () => {
  const root = tmp("pandian-edge-init-");
  try {
    assert.throws(() => postgres.initdbIfNeeded({ pgBin: "B", pgdata: path.join(root, "pgdata"), root, password: "pw",
      platform: "win32", run: () => ({ status: 1, stderr: "initdb: error: bad locale" }) }), /initdb failed: initdb: error: bad locale/);
    assert.ok(!fs.existsSync(path.join(root, ".pgpw")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("initdb: the pwfile is removed when the runner throws", () => {
  const root = tmp("pandian-edge-init-");
  try {
    assert.throws(() => postgres.initdbIfNeeded({ pgBin: "B", pgdata: path.join(root, "pgdata"), root, password: "pw",
      platform: "linux", run: () => { throw new Error("spawn exploded"); } }), /spawn exploded/);
    assert.ok(!fs.existsSync(path.join(root, ".pgpw")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("initdb: a bad binary path (real spawnSync) fails and removes the pwfile", () => {
  const root = tmp("pandian-edge-init-");
  try {
    assert.throws(() => postgres.initdbIfNeeded({ pgBin: path.join(root, "no such bin"), pgdata: path.join(root, "pgdata"),
      root, password: "pw" }), /initdb failed/);
    assert.ok(!fs.existsSync(path.join(root, ".pgpw")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("initdb: an initialised cluster (PG_VERSION present) is not touched", () => {
  const root = tmp("pandian-edge-init-");
  const pgdata = path.join(root, "pgdata");
  fs.mkdirSync(pgdata);
  fs.writeFileSync(path.join(pgdata, "PG_VERSION"), "17\n");
  const statuses = [];
  try {
    postgres.initdbIfNeeded({ pgBin: "B", pgdata, root, password: "pw", status: (s) => statuses.push(s), run: neverRun });
    assert.deepEqual(statuses, []);
    assert.ok(!fs.existsSync(path.join(root, ".pgpw")));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// --- start failure / stop edges (injected) ----------------------------------

test("win32 start failure: the log tail wins over stderr, and is capped", () => {
  const logsDir = tmp("pandian-edge-log-");
  try {
    fs.writeFileSync(path.join(logsDir, "postgres.log"), "x".repeat(5000) + "FATAL: could not bind");
    assert.throws(() => postgres.start({ pgBin: "B", pgdata: "D", logsDir, port: 1, platform: "win32",
      run: () => ({ status: 1, stderr: "ignored" }) }), (e) => {
      assert.match(e.message, /^pg_ctl start failed \(exit 1\): x+FATAL: could not bind$/);
      assert.ok(!e.message.includes("ignored"));
      assert.ok(e.message.length <= 2500);
      return true;
    });
  } finally { fs.rmSync(logsDir, { recursive: true, force: true }); }
});

test("win32 stop does not throw when pg_ctl stop fails (already stopped)", () => {
  assert.doesNotThrow(() => postgres.stop(null, { pgBin: "B", pgdata: "D", platform: "win32",
    run: () => ({ status: 1, stderr: 'pg_ctl: PID file "D/postmaster.pid" does not exist' }) }));
});

test("POSIX stop and kill swallow a child that is already gone", () => {
  const gone = { kill: () => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); } };
  assert.doesNotThrow(() => postgres.stop(gone, { pgBin: "B", pgdata: "D", platform: "linux", run: neverRun }));
  assert.doesNotThrow(() => postgres.kill(gone));
});

// --- supervisor source sanity ------------------------------------------------

test("supervisor.js is valid UTF-8 (status strings are not mis-encoded)", () => {
  const buf = fs.readFileSync(path.join(__dirname, "supervisor.js"));
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  const bad = text.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => l.includes("�"));
  assert.deepEqual(bad, [], "lines with invalid UTF-8 bytes");
});

// --- real binaries (win32 + PANDIAN_PG_BIN) ---------------------------------

const PG_BIN = process.env.PANDIAN_PG_BIN;
const PG_CTL = PG_BIN && path.join(PG_BIN, "pg_ctl.exe");
const realSkip = process.platform !== "win32" ? "pg_ctl lifecycle is Windows-only"
  : !PG_BIN || !fs.existsSync(path.join(PG_BIN, pgExe("pg_ctl"))) ? "set PANDIAN_PG_BIN to the fetched pg/bin" : false;

const started = new Set(); // pgdata dirs this file may have started
const tempRoots = new Set();
after(() => {
  for (const pgdata of started) {
    // Explicit binary and this test's own data dir only; immediate mode so a
    // failed test never leaves a server behind.
    spawnSync(PG_CTL, ["stop", "-D", pgdata, "-m", "immediate", "-w"], { stdio: "ignore", timeout: 60_000 });
  }
  for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
});

const freePort = () => new Promise((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
});
const status = (pgdata) => spawnSync(PG_CTL, ["status", "-D", pgdata], { stdio: "ignore" }).status;
const connect = (port) => new Promise((res, rej) => {
  net.connect(port, "127.0.0.1").on("connect", function () { this.end(); res(); }).on("error", rej);
});

async function cluster(prefix, sub = "pgdata") {
  const dir = tmp(prefix);
  tempRoots.add(dir);
  const pgdata = path.join(dir, sub);
  const logsDir = path.join(dir, "logs");
  fs.mkdirSync(logsDir);
  const port = await freePort();
  const pg = { pgBin: PG_BIN, pgdata };
  postgres.initdbIfNeeded({ ...pg, root: dir, password: "pw" });
  assert.ok(!fs.existsSync(path.join(dir, ".pgpw")), "pwfile removed");
  started.add(pgdata);
  return { dir, pgdata, logsDir, port, pg, startIt: () => postgres.start({ ...pg, logsDir, port }) };
}

test("win32 real: start, stop, start again on the same pgdata", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian-edge-restart-");
  assert.equal(c.startIt(), null);
  await connect(c.port);
  postgres.stop(null, c.pg);
  assert.equal(status(c.pgdata), 3);
  await assert.rejects(connect(c.port));
  assert.equal(postgres.prepareStart(c.pg), "none", "a clean stop leaves no pid file");
  assert.equal(c.startIt(), null);
  await connect(c.port);
  assert.equal(status(c.pgdata), 0);
  postgres.stop(null, c.pg);
  assert.equal(status(c.pgdata), 3);
});

test("win32 real: stop on an already stopped server does not throw", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian-edge-stopped-");
  assert.equal(status(c.pgdata), 3);
  assert.doesNotThrow(() => postgres.stop(null, c.pg));
  c.startIt();
  postgres.stop(null, c.pg);
  assert.doesNotThrow(() => postgres.stop(null, c.pg), "a second stop is a no-op");
  assert.equal(status(c.pgdata), 3);
});

test("win32 real: prepareStart stops a live cluster, then a new start succeeds", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian-edge-live-");
  c.startIt();
  await connect(c.port);
  assert.equal(postgres.prepareStart(c.pg), "stop");
  assert.equal(status(c.pgdata), 3);
  assert.ok(!pidExists(c.pgdata));
  assert.equal(c.startIt(), null);
  await connect(c.port);
  postgres.stop(null, c.pg);
});

test("win32 real: prepareStart removes a stale pid file of a dead pid, then starts", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian-edge-stale-");
  fs.writeFileSync(path.join(c.pgdata, "postmaster.pid"), `${deadPid()}\n${c.pgdata}\n1700000000\n${c.port}\n\n127.0.0.1\n0 0\nready   \n`);
  assert.equal(postgres.prepareStart(c.pg), "remove");
  assert.ok(!pidExists(c.pgdata));
  assert.equal(c.startIt(), null);
  await connect(c.port);
  postgres.stop(null, c.pg);
  assert.equal(status(c.pgdata), 3);
});

test("win32 real: a pgdata path containing a space", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian edge space-", "pg data dir");
  assert.ok(c.pgdata.includes(" "));
  assert.equal(c.startIt(), null);
  await connect(c.port);
  assert.equal(postgres.prepareStart(c.pg), "stop");
  assert.equal(c.startIt(), null);
  await connect(c.port);
  postgres.stop(null, c.pg);
  assert.equal(status(c.pgdata), 3);
});

test("win32 real: a pgdata path with non-ASCII characters", { skip: realSkip, timeout: 180_000 }, async () => {
  const c = await cluster("pandian-edge-zoë-", "données");
  assert.equal(c.startIt(), null);
  await connect(c.port);
  postgres.stop(null, c.pg);
  assert.equal(status(c.pgdata), 3);
});

test("win32 real: a taken port fails fast with the log tail in the error", { skip: realSkip, timeout: 120_000 }, async () => {
  const c = await cluster("pandian-edge-busy-");
  const blocker = net.createServer();
  await new Promise((res) => blocker.listen(c.port, "127.0.0.1", res));
  try {
    const t0 = Date.now();
    assert.throws(() => c.startIt(), (e) => {
      assert.match(e.message, /^pg_ctl start failed \(exit \d+\): /);
      assert.match(e.message, /could not (bind|create any TCP\/IP sockets)/i);
      return true;
    });
    assert.ok(Date.now() - t0 < 60_000, `pg_ctl start returned after ${Date.now() - t0} ms`);
    assert.equal(status(c.pgdata), 3, "no server left running");
  } finally {
    await new Promise((res) => blocker.close(res));
  }
});
