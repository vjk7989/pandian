// The local Postgres lifecycle: initdb, stale-pid handling, start and stop.
//
// POSIX runs `postgres` directly as a supervised child and stops it with
// SIGINT (fast shutdown). Windows cannot do either: postgres.exe refuses an
// elevated token (pg_ctl restricts its own), and Windows has no SIGINT for a
// fast shutdown. There the server is driven through `pg_ctl`, which detaches
// the server, so no child handle exists to watch.

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { PORTS, pgExe } = require("./config");
const { localEnvironment } = require("./environment");

// macOS keeps initdb's default locale; Windows and Linux use the builtin
// provider (ADR-22).
function initdbArgs({ pgdata, pwfile, platform = process.platform }) {
  const args = ["-D", pgdata, "-U", "postgres", "-E", "UTF8", "--auth=scram-sha-256", `--pwfile=${pwfile}`];
  if (platform !== "darwin") args.push("--locale-provider=builtin", "--builtin-locale=C.UTF-8");
  return args;
}

// Server options shared by both start paths: loopback TCP only, no socket dir.
function serverOptions(port = PORTS.postgres) {
  return ["-p", String(port), "-c", "listen_addresses=127.0.0.1", "-k", ""];
}

function ctlStartArgs({ pgdata, logFile, port }) {
  return ["start", "-w", "-D", pgdata, "-l", logFile, "-o", '-p ' + port + ' -c listen_addresses=127.0.0.1 -k ""'];
}
const ctlStopArgs = (pgdata) => ["stop", "-D", pgdata, "-m", "fast", "-w"];
const ctlStatusArgs = (pgdata) => ["status", "-D", pgdata];

// What to do with an existing postmaster.pid. `running` is whether a server
// still owns it. A dead owner leaves a stale file that blocks startup: remove
// it. A live one is left for postgres to refuse on POSIX, and stopped through
// pg_ctl on Windows so the new start does not collide with it.
function stalePidAction({ pidFileExists, running, platform = process.platform }) {
  if (!pidFileExists) return "none";
  if (!running) return "remove";
  return platform === "win32" ? "stop" : "keep";
}

function runCtl(pgBin, args, { platform, run = spawnSync, env = localEnvironment(), stdio }) {
  return run(path.join(pgBin, pgExe("pg_ctl", platform)), args, { encoding: "utf8", env, ...(stdio && { stdio }) });
}

function initdbIfNeeded({ pgBin, pgdata, root, password, status = () => {}, platform = process.platform, run = spawnSync, env = localEnvironment() }) {
  if (fs.existsSync(path.join(pgdata, "PG_VERSION"))) return;
  status("Creating local database (first run)…");
  const pwfile = path.join(root, ".pgpw");
  fs.writeFileSync(pwfile, password + "\n", { mode: 0o600 });
  try {
    const res = run(path.join(pgBin, pgExe("initdb", platform)),
      initdbArgs({ pgdata, pwfile, platform }), { encoding: "utf8", env });
    if (res.status !== 0) {
      throw new Error(`initdb failed: ${(res.stderr || "").slice(0, 2000)}`);
    }
  } finally {
    fs.rmSync(pwfile, { force: true });
  }
}

function pidFileRunning({ pgBin, pgdata, pidFile, platform, run, env }) {
  if (platform === "win32") {
    // pg_ctl status: 0 running, 3 not running, 4 no accessible data directory.
    // Anything else (including null: pg_ctl could not run) says nothing about
    // the server, so the pid file must not be touched.
    const { status } = runCtl(pgBin, ctlStatusArgs(pgdata), { platform, run, env });
    if (status === 0) return true;
    if (status === 3 || status === 4) return false;
    throw new Error(`pg_ctl status exited with ${status}; cannot tell whether postgres is running`);
  }
  const pid = Number(fs.readFileSync(pidFile, "utf8").split("\n")[0]);
  // An empty or truncated file parses as 0 (or NaN); kill(0, 0) would report
  // the caller's own process group as alive, so only a real pid can own it.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Clears what would block a start. A previous hard kill (crash, force-quit)
// can leave a stale pid file; remove it only when no postgres owns it.
function prepareStart({ pgBin, pgdata, platform = process.platform, run = spawnSync, env = localEnvironment() }) {
  const pidFile = path.join(pgdata, "postmaster.pid");
  const pidFileExists = fs.existsSync(pidFile);
  const running = pidFileExists && pidFileRunning({ pgBin, pgdata, pidFile, platform, run, env });
  const action = stalePidAction({ pidFileExists, running, platform });
  if (action === "remove") fs.rmSync(pidFile, { force: true });
  if (action === "stop") stopCluster({ pgBin, pgdata, platform, run, env });
  return action;
}

function stopCluster({ pgBin, pgdata, platform, run, env }) {
  return runCtl(pgBin, ctlStopArgs(pgdata), { platform, run, env });
}

// POSIX: spawn postgres through the supervisor's spawnService and return the
// child. Windows: pg_ctl start -w returns once the server accepts connections;
// there is no child, so this returns null.
function start({ pgBin, pgdata, logsDir, port = PORTS.postgres, platform = process.platform, spawnService, run = spawnSync, env = localEnvironment() }) {
  if (platform !== "win32") {
    return spawnService("postgres", path.join(pgBin, pgExe("postgres", platform)),
      ["-D", pgdata, ...serverOptions(port)]);
  }
  const logFile = path.join(logsDir, "postgres.log");
  // The detached server must not inherit a pipe we wait on, so output is not
  // captured; -l sends the server's output to the log, which a failure reads.
  const res = runCtl(pgBin, ctlStartArgs({ pgdata, logFile, port }), { platform, run, env, stdio: "ignore" });
  if (res.status !== 0) {
    let tail = "";
    try { tail = fs.readFileSync(logFile, "utf8").slice(-2000); } catch { /* no log yet */ }
    throw new Error(`pg_ctl start failed (exit ${res.status}): ${tail || (res.stderr || "")}`.slice(0, 2500));
  }
  return null;
}

// Fast shutdown: SIGINT to the child on POSIX, pg_ctl stop on Windows.
function stop(proc, { pgBin, pgdata, platform = process.platform, run = spawnSync, env = localEnvironment() }) {
  if (platform === "win32") {
    stopCluster({ pgBin, pgdata, platform, run, env });
    return;
  }
  try { proc.kill("SIGINT"); } catch { /* already gone */ }
}

// Last resort once the stop deadline passes (POSIX child only).
function kill(proc) {
  try { proc.kill("SIGKILL"); } catch { /* already gone */ }
}

module.exports = {
  initdbArgs, serverOptions, ctlStartArgs, ctlStopArgs, ctlStatusArgs,
  stalePidAction, initdbIfNeeded, prepareStart, start, stop, kill,
};
