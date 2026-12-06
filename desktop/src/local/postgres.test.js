const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const postgres = require("./postgres");
const { pgExe } = require("./config");

test("initdb args: builtin locale on win32 and linux, default locale on macOS", () => {
  const base = { pgdata: "/d", pwfile: "/p" };
  const locale = ["--locale-provider=builtin", "--builtin-locale=C.UTF-8"];
  for (const platform of ["win32", "linux"]) {
    const args = postgres.initdbArgs({ ...base, platform });
    assert.deepEqual(args.slice(-2), locale);
    assert.ok(args.includes("--pwfile=/p") && args.includes("--auth=scram-sha-256"));
  }
  const mac = postgres.initdbArgs({ ...base, platform: "darwin" });
  assert.ok(!mac.some((a) => a.includes("locale")));
});

test("pg_ctl argument building", () => {
  assert.deepEqual(postgres.ctlStartArgs({ pgdata: "D", logFile: "L", port: 42810 }),
    ["start", "-w", "-D", "D", "-l", "L", "-o", '-p 42810 -c listen_addresses=127.0.0.1 -k ""']);
  assert.deepEqual(postgres.ctlStopArgs("D"), ["stop", "-D", "D", "-m", "fast", "-w"]);
  assert.deepEqual(postgres.ctlStatusArgs("D"), ["status", "-D", "D"]);
  assert.deepEqual(postgres.serverOptions(1), ["-p", "1", "-c", "listen_addresses=127.0.0.1", "-k", ""]);
});

test("stale pid decisions", () => {
  const act = (pidFileExists, running, platform) => postgres.stalePidAction({ pidFileExists, running, platform });
  for (const platform of ["win32", "linux", "darwin"]) {
    assert.equal(act(false, false, platform), "none");
    assert.equal(act(true, false, platform), "remove");
  }
  assert.equal(act(true, true, "win32"), "stop");
  assert.equal(act(true, true, "linux"), "keep");
  assert.equal(act(true, true, "darwin"), "keep");
});

test("start: POSIX spawns postgres directly; win32 runs pg_ctl and returns no child", () => {
  const spawned = [];
  const child = {};
  const spawnService = (...a) => { spawned.push(a); return child; };
  assert.equal(postgres.start({ pgBin: "B", pgdata: "D", logsDir: "L", port: 7, platform: "linux", spawnService }), child);
  assert.deepEqual(spawned[0], ["postgres", path.join("B", "postgres"),
    ["-D", "D", "-p", "7", "-c", "listen_addresses=127.0.0.1", "-k", ""]]);

  const runs = [];
  const run = (bin, args) => { runs.push([bin, args]); return { status: 0 }; };
  assert.equal(postgres.start({ pgBin: "B", pgdata: "D", logsDir: "L", port: 7, platform: "win32", spawnService, run }), null);
  assert.equal(spawned.length, 1);
  assert.equal(runs[0][0], path.join("B", "pg_ctl.exe"));
  assert.deepEqual(runs[0][1].slice(0, 6), ["start", "-w", "-D", "D", "-l", path.join("L", "postgres.log")]);
  assert.throws(() => postgres.start({ pgBin: "B", pgdata: "D", logsDir: "L", platform: "win32", run: () => ({ status: 1, stderr: "boom" }) }), /boom/);
});

test("stop: SIGINT on POSIX, pg_ctl stop on win32; kill sends SIGKILL", () => {
  const sigs = [];
  const proc = { kill: (s) => sigs.push(s) };
  postgres.stop(proc, { pgBin: "B", pgdata: "D", platform: "linux" });
  postgres.kill(proc);
  assert.deepEqual(sigs, ["SIGINT", "SIGKILL"]);
  const runs = [];
  postgres.stop(null, { pgBin: "B", pgdata: "D", platform: "win32", run: (b, a) => { runs.push([b, a]); return { status: 0 }; } });
  assert.deepEqual(runs, [[path.join("B", "pg_ctl.exe"), ["stop", "-D", "D", "-m", "fast", "-w"]]]);
});

test("prepareStart handles a stale pid file per platform", () => {
  const mk = () => {
    const pgdata = fs.mkdtempSync(path.join(os.tmpdir(), "pandian-pid-"));
    fs.writeFileSync(path.join(pgdata, "postmaster.pid"), "999999\n");
    return pgdata;
  };
  const dead = mk();
  assert.equal(postgres.prepareStart({ pgBin: "B", pgdata: dead, platform: "win32", run: () => ({ status: 3 }) }), "remove");
  assert.ok(!fs.existsSync(path.join(dead, "postmaster.pid")));
  const live = mk();
  const calls = [];
  const run = (b, a) => { calls.push(a[0]); return { status: a[0] === "status" ? 0 : 0 }; };
  assert.equal(postgres.prepareStart({ pgBin: "B", pgdata: live, platform: "win32", run }), "stop");
  assert.deepEqual(calls, ["status", "stop"]);
  const none = fs.mkdtempSync(path.join(os.tmpdir(), "pandian-pid-"));
  assert.equal(postgres.prepareStart({ pgBin: "B", pgdata: none, platform: "win32", run }), "none");
  fs.rmSync(none, { recursive: true, force: true });
  fs.rmSync(dead, { recursive: true, force: true });
  fs.rmSync(live, { recursive: true, force: true });
});

// Real binaries: a Windows cluster is initialised, started and stopped through pg_ctl.
const PG_BIN = process.env.PANDIAN_PG_BIN;
test("win32: a real cluster starts and stops through pg_ctl", {
  skip: process.platform !== "win32" ? "pg_ctl lifecycle is Windows-only"
    : !PG_BIN || !fs.existsSync(path.join(PG_BIN, pgExe("pg_ctl"))) ? "set PANDIAN_PG_BIN to the fetched pg/bin" : false,
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pandian-pgctl-"));
  const pgdata = path.join(dir, "pgdata");
  const logsDir = path.join(dir, "logs");
  fs.mkdirSync(logsDir);
  const port = await new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
  const pg = { pgBin: PG_BIN, pgdata };
  try {
    postgres.initdbIfNeeded({ ...pg, root: dir, password: "pw" });
    assert.ok(fs.existsSync(path.join(pgdata, "PG_VERSION")));
    assert.ok(!fs.existsSync(path.join(dir, ".pgpw")), "pwfile removed");
    assert.equal(postgres.start({ ...pg, logsDir, port }), null);
    await new Promise((res, rej) => net.connect(port, "127.0.0.1").on("connect", function () { this.end(); res(); }).on("error", rej));
    // A live cluster at boot is stopped before the new start.
    assert.equal(postgres.prepareStart(pg), "stop");
    assert.equal(spawnSync(path.join(PG_BIN, "pg_ctl.exe"), ["status", "-D", pgdata]).status, 3);
    postgres.start({ ...pg, logsDir, port });
    postgres.stop(null, pg);
    assert.equal(spawnSync(path.join(PG_BIN, "pg_ctl.exe"), ["status", "-D", pgdata]).status, 3);
  } finally {
    postgres.stop(null, pg);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
