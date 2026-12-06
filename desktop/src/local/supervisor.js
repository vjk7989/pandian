// The local stack supervisor — docker-compose reimplemented as a process
// tree, so `Pandian.app` can run the entire product on one Mac with nothing
// installed.
//
// It boots, in dependency order (mirroring compose's depends_on/healthcheck
// chain): Postgres → GoTrue (runs its own auth migrations) → product schema
// bootstrap + migration ledger → PostgREST → gateway proxy → backend →
// frontend. All ports are loopback-only. Every child's stdout/stderr goes to
// a log file under userData/local/logs.
//
// The web app and backend run byte-identical to the compose stack — this
// module replaces docker-compose.yml, nothing else. Where a step here looks
// odd, the compose file is the reference (db-init's wait-for-auth.users,
// roles.sql, gateway.conf, the backend env block).

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const http = require("http");
const {
  PORTS,
  FRONTEND_URL,
  GATEWAY_URL,
  BACKEND_URL,
  stackPaths,
  dataPaths,
} = require("./config");
const { loadOrCreateSecrets } = require("./secrets");
const { startGateway } = require("./gateway");
const { localEnvironment } = require("./environment");
const { installBundledWorkflows } = require("./workflows");
const postgres = require("./postgres");

const children = []; // [{name, proc}] in boot order
let gatewayServer = null;
// Postgres paths once started. On Windows pg_ctl detaches the server, so there
// is no child to track: stop goes through this instead, and readiness comes
// from the TCP probe in startLocalStack.
let pgContext = null;
let running = false;
// A boot in flight, and whether a stop has asked it to give up. Quitting
// during the first-run boot (about a minute) must still stop every child,
// and must stop the boot from spawning more after the stop has run.
let booting = false;
let aborted = false;

function throwIfAborted() {
  if (aborted) throw new Error("local stack stopped during boot");
}

function log(dirs, name) {
  const file = fs.openSync(path.join(dirs.logs, `${name}.log`), "a");
  return file;
}

// A child that handled SIGTERM and returned exits with a code; a child the
// signal simply killed (PostgREST, or anything macOS terminates) exits with
// `exitCode === null` and `signalCode` set. Both are "gone". Testing only
// exitCode made stopLocalStack wait its full 10 s deadline on every quit
// (PostgREST always dies by signal) and let waitFor keep polling a
// signal-killed child for the whole 60 s boot timeout instead of failing
// fast.
function hasExited(proc) {
  return proc.exitCode !== null || proc.signalCode !== null;
}

function spawnService(name, bin, args, { env, cwd, dirs }) {
  throwIfAborted();
  const out = log(dirs, name);
  const proc = spawn(bin, args, {
    env: localEnvironment(env),
    cwd,
    stdio: ["ignore", out, out],
  });
  children.push({ name, proc });
  return proc;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(name, probe, { timeoutMs = 60_000, intervalMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    throwIfAborted();
    try {
      if (await probe()) return;
    } catch (err) {
      lastErr = err;
    }
    // A crashed child never becomes healthy — fail fast with its name so the
    // error page can point at the right log file.
    const dead = children.find((c) => hasExited(c.proc));
    if (dead) {
      const how = dead.proc.signalCode ? `on ${dead.proc.signalCode}` : `with code ${dead.proc.exitCode}`;
      throw new Error(`${dead.name} exited ${how} while waiting for ${name}`);
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${name}${lastErr ? `: ${lastErr.message}` : ""}`);
}

function httpOk(url, allow = [200]) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(allow.includes(res.statusCode));
    });
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// --- Postgres helpers -------------------------------------------------------
// The bundled zonky Postgres ships only initdb/pg_ctl/postgres — no psql, no
// pg_isready — so all SQL goes through the pure-JS `pg` client instead.
// Schema bootstrap and the migration ledger live in ./schema.js, bound here
// to the running local Postgres through `withPg`; upgrade.test.js binds the
// same functions to a throwaway cluster so CI upgrades an old schema through
// exactly this code path.

const { Client } = require("pg");
const schema = require("./schema");

async function withPg(secrets, fn) {
  const client = new Client({
    host: "127.0.0.1",
    port: PORTS.postgres,
    user: "postgres",
    password: secrets.dbPassword,
    database: "postgres",
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const pgValue = (secrets, sql) => schema.pgValue((fn) => withPg(secrets, fn), sql);

async function pgReachable(secrets) {
  try {
    await withPg(secrets, (client) => client.query("select 1"));
    return true;
  } catch {
    return false;
  }
}

// The pg dist relies on version-name dylib symlinks (libzstd.1.dylib →
// libzstd.1.5.7.dylib). npm tarballs can't carry symlinks (the fetch script
// hydrates them from pg-symlinks.json) and packaging can drop them again —
// so hydrate idempotently at boot from the same manifest the npm package
// ships. Skips silently when the links already exist.
function hydratePgSymlinks(paths) {
  const pgRoot = path.dirname(paths.pgBin);
  const manifest = path.join(pgRoot, "pg-symlinks.json");
  if (!fs.existsSync(manifest)) return;
  for (const link of JSON.parse(fs.readFileSync(manifest, "utf8"))) {
    const src = link.source.replace(/^native\//, "");
    const dst = path.join(pgRoot, link.target.replace(/^native\//, ""));
    if (fs.existsSync(dst)) continue;
    try {
      fs.symlinkSync(
        path.relative(path.dirname(dst), path.join(pgRoot, src)),
        dst,
      );
    } catch { /* read-only resources with links intact, or a race — fine */ }
  }
}

function sofficeCandidates(platform, env) {
  if (platform === "win32") {
    // Windows env names are case-insensitive; a plain-object copy may spell them PROGRAMFILES.
    const envGet = (name) => env[Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())];
    return [envGet("ProgramFiles"), envGet("ProgramFiles(x86)")]
      .filter(Boolean)
      .map((dir) => path.win32.join(dir, "LibreOffice", "program", "soffice.exe"));
  }
  if (platform === "linux") {
    return ["/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/lib/libreoffice/program/soffice"];
  }
  return ["/Applications/LibreOffice.app/Contents/MacOS/soffice"];
}

function findSoffice(platform = process.platform, env = process.env, exists = fs.existsSync) {
  return sofficeCandidates(platform, env).find((candidate) => exists(candidate)) ?? null;
}

// --- The boot sequence ------------------------------------------------------

/**
 * The backend runs on Electron's bundled Node (ELECTRON_RUN_AS_NODE), not on
 * a Node the user installs, so its engines floor is checked against that
 * Node before the backend is spawned. Without this, an Electron downgrade or
 * major change below backend/package.json's floor would crash the backend at boot
 * inside undici (PANDIAN-BACKEND-3R). The backend's own check script (staged
 * next to its package.json) runs on the same binary and flags the backend
 * will get, so the rule lives in one place and the Node checked is the Node
 * the backend runs on. It runs as a child process rather than a require():
 * its path is only known at run time (repo checkout or app bundle).
 * `env` is merged over process.env (tests use it to fake the version).
 */
function assertBackendNodeSupported(backendDir, env = {}) {
  const check = spawnSync(
    process.execPath,
    [path.join(backendDir, "scripts", "check-node-version.cjs")],
    { cwd: backendDir, env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" },
  );
  if (check.status !== 0) {
    const problem = (check.stderr || "").trim() || String(check.error || `exit ${check.status}`);
    throw new Error(`This build runs the backend on Electron's Node. ${problem}`);
  }
}

function localModelPort() {
  const port = Number(process.env.PANDIAN_E2E_OLLAMA_PORT);
  return process.env.PANDIAN_USER_DATA_DIR && Number.isInteger(port) && port > 0 && port <= 65535
    ? port : 11434;
}

function postgrestEnv(secrets, platform = process.platform) {
  return {
    PGRST_DB_URI: `postgres://authenticator:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${PORTS.postgres}/postgres`,
    PGRST_DB_SCHEMAS: "public",
    PGRST_DB_ANON_ROLE: "anon",
    PGRST_JWT_SECRET: secrets.jwtSecret,
    PGRST_SERVER_HOST: "127.0.0.1",
    PGRST_SERVER_PORT: String(PORTS.postgrest),
    // libpq's libintl does a non-thread-safe default-locale lookup when no
    // locale variable is set; postgrest.exe's RTS threads race on it and abort.
    ...(platform === "win32" && { LC_ALL: "C" }),
  };
}

// Boot failures are otherwise visible only as a generic page, so the message
// and stack go to logs/boot.log beside the services' logs. Per-install secrets
// are masked, plain and URL-encoded, since errors can echo connection strings.
function logBootFailure(dirs, err, secrets, now = new Date()) {
  try {
    let text = err instanceof Error ? (err.stack || err.message) : String(err);
    for (const value of Object.values(secrets || {})) {
      if (typeof value !== "string" || value.length < 8) continue;
      for (const form of new Set([value, encodeURIComponent(value)])) text = text.split(form).join("[redacted]");
    }
    fs.appendFileSync(path.join(dirs.logs, "boot.log"), `${now.toISOString()} local stack failed to boot\n${text}\n\n`);
  } catch { /* logging must never mask the boot error */ }
}

async function startLocalStack(app, status = () => {}) {
  if (running) return { frontendUrl: FRONTEND_URL };
  if (booting) throw new Error("local stack is already starting");
  const paths = stackPaths(app);
  const dirs = dataPaths(app);
  for (const d of [dirs.root, dirs.storage, dirs.logs]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const secrets = loadOrCreateSecrets(dirs.secretsFile);

  booting = true;
  aborted = false;
  try {
    // 1. Postgres
    hydratePgSymlinks(paths);
    postgres.initdbIfNeeded({
      pgBin: paths.pgBin, pgdata: dirs.pgdata, root: dirs.root,
      password: secrets.dbPassword, status,
    });
    status("Starting database…");
    const pg = { pgBin: paths.pgBin, pgdata: dirs.pgdata };
    pgContext = pg;
    postgres.prepareStart(pg);
    throwIfAborted();
    postgres.start({
      ...pg, logsDir: dirs.logs,
      spawnService: (name, bin, args) => spawnService(name, bin, args, { dirs }),
    });
    await waitFor("postgres", () => pgReachable(secrets));
    await schema.bootstrapRoles((fn) => withPg(secrets, fn), secrets.dbPassword);
    throwIfAborted();

    // 2. GoTrue — applies its own migrations (creates auth.users) at boot.
    status("Starting auth…");
    // No args: the root command migrates then serves, exactly what the
    // supabase/gotrue container entrypoint does.
    spawnService("gotrue", paths.gotrue, [], {
      dirs,
      cwd: path.dirname(paths.gotrue),
      env: {
        GOTRUE_API_HOST: "127.0.0.1",
        PORT: String(PORTS.gotrue),
        GOTRUE_API_PORT: String(PORTS.gotrue),
        API_EXTERNAL_URL: GATEWAY_URL,
        GOTRUE_DB_DRIVER: "postgres",
        GOTRUE_DB_NAMESPACE: "auth",
        GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${PORTS.postgres}/postgres`,
        GOTRUE_DB_MIGRATIONS_PATH: paths.gotrueMigrations,
        GOTRUE_SITE_URL: FRONTEND_URL,
        GOTRUE_URI_ALLOW_LIST: "*",
        GOTRUE_JWT_SECRET: secrets.jwtSecret,
        GOTRUE_JWT_EXP: "3600",
        GOTRUE_JWT_AUD: "authenticated",
        GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated",
        GOTRUE_JWT_ADMIN_ROLES: "service_role",
        GOTRUE_DISABLE_SIGNUP: "false",
        GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
        GOTRUE_EXTERNAL_PHONE_ENABLED: "false",
        // Autoconfirm keeps signup fully offline. There is no SMTP server:
        // password recovery by email is documented as unavailable in local
        // mode (the connect screen says so) — GoTrue only touches SMTP when
        // asked to actually send.
        GOTRUE_MAILER_AUTOCONFIRM: "true",
        GOTRUE_SMTP_ADMIN_EMAIL: "admin@pandian.local",
        GOTRUE_SMTP_SENDER_NAME: "Pandian",
        GOTRUE_MAILER_URLPATHS_CONFIRMATION: "/auth/v1/verify",
        GOTRUE_MAILER_URLPATHS_RECOVERY: "/auth/v1/verify",
        GOTRUE_MAILER_URLPATHS_INVITE: "/auth/v1/verify",
        GOTRUE_MAILER_URLPATHS_EMAIL_CHANGE: "/auth/v1/verify",
      },
    });
    await waitFor("gotrue (auth.users)", async () =>
      (await pgValue(secrets, "select to_regclass('auth.users') is not null;")) === "true"
      && (await httpOk(`http://127.0.0.1:${PORTS.gotrue}/health`)),
      { timeoutMs: 120_000 });

    // 3. Product schema
    await schema.applySchema((fn) => withPg(secrets, fn), paths.backendDir, status);
    status("Preparing local workflows…");
    await withPg(secrets, (client) => installBundledWorkflows({
      client,
      backendDir: paths.backendDir,
      storageRoot: dirs.storage,
    }));
    throwIfAborted();

    // 4. PostgREST
    status("Starting data API…");
    spawnService("postgrest", paths.postgrest, [], {
      dirs,
      env: postgrestEnv(secrets),
    });
    await waitFor("postgrest", () =>
      httpOk(`http://127.0.0.1:${PORTS.postgrest}/`, [200, 401]));

    // 5. Gateway proxy (in-process)
    gatewayServer = await startGateway({ anonKey: secrets.anonKey, serviceRoleKey: secrets.serviceRoleKey });
    throwIfAborted();

    // 6. Backend — Electron's own binary in Node mode, so no separate
    // runtime ships with the app.
    status("Starting Pandian services…");
    assertBackendNodeSupported(paths.backendDir);
    const soffice = findSoffice();
    spawnService("backend", process.execPath,
      [path.join(paths.backendDir, "dist", "index.js")], {
      dirs,
      cwd: paths.backendDir,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        // Local HTTP needs non-Secure session cookies, matching local Compose.
        NODE_ENV: "development",
        PORT: String(PORTS.backend),
        HOST: "127.0.0.1",
        FRONTEND_URL,
        API_PUBLIC_URL: `${FRONTEND_URL}/api`,
        SUPABASE_URL: GATEWAY_URL,
        SUPABASE_PUBLISHABLE_KEY: secrets.anonKey,
        SUPABASE_SECRET_KEY: secrets.serviceRoleKey,
        STORAGE_DRIVER: "fs",
        STORAGE_FS_ROOT: dirs.storage,
        PANDIAN_DESKTOP_BACKEND: "1",
        PANDIAN_DESKTOP_PI_JOURNAL_DIR: path.join(dirs.root, "pi-turn-journal"),
        BACKEND_PUBLIC_URL: BACKEND_URL,
        DOWNLOAD_SIGNING_SECRET: secrets.downloadSigningSecret,
        USER_API_KEYS_ENCRYPTION_SECRET: secrets.userApiKeysEncryptionSecret,
        // Packaged UI tests isolate both the user profile and the model server.
        OLLAMA_BASE_URL: `http://127.0.0.1:${localModelPort()}/v1`,
        // The backend's per-IP rate limits (backend/src/app.ts) are sized for
        // a shared server where one IP is one client among many. Here every
        // request is 127.0.0.1 and there is exactly one user, so the server
        // defaults (300 general requests per 15 min, 30 chat turns per 15
        // min) are hit by ordinary browsing — a page tour of the product
        // drew 429s inside three minutes. Nothing on loopback needs DoS
        // protection; the chat/upload/export lanes keep a generous ceiling
        // as a guard against a runaway client burning the user's own key.
        RATE_LIMIT_GENERAL_MAX: "100000",
        RATE_LIMIT_BLOB_UPLOAD_MAX: "100000",
        RATE_LIMIT_TOOL_RESULT_MAX: "100000",
        RATE_LIMIT_CHAT_MAX: "600",
        RATE_LIMIT_CHAT_CREATE_MAX: "600",
        RATE_LIMIT_EXPORT_MAX: "100",
        RATE_LIMIT_UPLOAD_MAX: "500",
        ...(soffice ? { SOFFICE_BINARY_PATH: soffice } : {}),
      },
    });
    await waitFor("backend", () => httpOk(`${BACKEND_URL}/health`));

    // 7. Frontend (Next standalone server)
    const serverJs = path.join(paths.frontendStandalone, "server.js");
    spawnService("frontend", process.execPath, [serverJs], {
      dirs,
      cwd: paths.frontendStandalone,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        PORT: String(PORTS.frontend),
        HOSTNAME: "127.0.0.1",
        NODE_ENV: "production",
        API_BASE_URL: BACKEND_URL,
      },
    });
    await waitFor("frontend", () => httpOk(`${FRONTEND_URL}/login`, [200, 307, 308]));

    throwIfAborted();
    running = true;
    status("Ready");
    return { frontendUrl: FRONTEND_URL };
  } catch (err) {
    logBootFailure(dirs, err, secrets);
    await stopLocalStack(paths);
    throw err;
  } finally {
    booting = false;
  }
}

async function stopLocalStack(paths) {
  running = false;
  if (booting) aborted = true;
  if (gatewayServer) {
    try { gatewayServer.close(); } catch { /* already closed */ }
    gatewayServer = null;
  }
  // Reverse boot order; postgres last so nothing loses its database mid-write.
  for (const { name, proc } of [...children].reverse()) {
    if (hasExited(proc)) continue;
    try {
      // SIGINT is postgres "fast shutdown" (rollback + clean stop) and a
      // normal terminate for the Node/Go services.
      if (name === "postgres") postgres.stop(proc, pgContext);
      else proc.kill("SIGTERM");
    } catch { /* already gone */ }
  }
  const deadline = Date.now() + 10_000;
  while (children.some((c) => !hasExited(c.proc)) && Date.now() < deadline) {
    await sleep(50);
  }
  // Windows: no postgres child exists; pg_ctl stops it, after the services.
  if (pgContext && process.platform === "win32") postgres.stop(null, pgContext);
  for (const { name, proc } of children) {
    if (!hasExited(proc)) {
      if (name === "postgres") postgres.kill(proc);
      else try { proc.kill("SIGKILL"); } catch { /* already gone */ }
    }
  }
  children.length = 0;
  pgContext = null;
}

function localStackRunning() {
  return running;
}

// True while anything needs stopping: a ready stack, a boot in flight, or
// children still alive. Quit handling uses this, not localStackRunning, so a
// quit during boot does not orphan postgres/gotrue on the fixed ports.
function localStackActive() {
  return running || booting || children.length > 0 || gatewayServer !== null;
}

module.exports = {
  assertBackendNodeSupported,
  startLocalStack,
  stopLocalStack,
  localStackRunning,
  localStackActive,
  hasExited,
  findSoffice,
  logBootFailure,
  postgrestEnv,
};
