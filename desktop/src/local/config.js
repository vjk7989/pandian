// Shared constants for the self-contained local stack.
//
// Fixed ports keep local service wiring stable across launches. The supervisor
// supplies these URLs at runtime; the frontend uses its same-origin /api
// gateway and carries no Supabase keys. Port conflicts fail startup.

const path = require("path");

const PORTS = {
  postgres: 42810,
  gotrue: 42811,
  postgrest: 42812,
  gateway: 42813, // backend-only Supabase auth/data gateway
  backend: 42814,
  frontend: 42815,
};

const FRONTEND_URL = `http://localhost:${PORTS.frontend}`;
const GATEWAY_URL = `http://localhost:${PORTS.gateway}`;
const BACKEND_URL = `http://localhost:${PORTS.backend}`;

// Where the binaries and built app live. Dev mode runs straight out of the
// repo checkout; the packaged app carries the same layout in resources.
function exe(name, platform) {
  return platform === "win32" && !/\.exe$/i.test(name) ? `${name}.exe` : name;
}

// Postgres binaries (initdb, pg_ctl, postgres) carry .exe on Windows.
function pgExe(name, platform = process.platform) {
  return exe(name, platform);
}

function stackPaths(app, platform = process.platform) {
  const repoRoot = path.resolve(__dirname, "..", "..", "..");
  const base = app.isPackaged
    ? path.join(process.resourcesPath, "local-stack")
    : path.join(repoRoot, "desktop", "local-stack");
  return {
    bin: path.join(base, "bin"),
    pgBin: path.join(base, "bin", "pg", "bin"),
    gotrue: path.join(base, "bin", exe("gotrue", platform)),
    gotrueMigrations: path.join(base, "bin", "gotrue-migrations"),
    postgrest: path.join(base, "bin", exe("postgrest", platform)),
    backendDir: app.isPackaged
      ? path.join(base, "app", "backend")
      : path.join(repoRoot, "backend"),
    // Next traces the standalone server from the repository root (the
    // Turbopack root in frontend/next.config.ts), so the server sits under a
    // frontend/ directory inside the standalone output, beside the traced
    // node_modules it resolves through.
    frontendStandalone: app.isPackaged
      ? path.join(base, "app", "frontend", "frontend")
      : path.join(repoRoot, "frontend", ".next", "standalone", "frontend"),
  };
}

// Per-install mutable state, quarantined under userData/local so wiping it
// resets the local product without touching shell settings.
// Linux keeps it under the XDG data directory and Windows under %LOCALAPPDATA%
// (a live Postgres cluster does not belong in a roaming profile), both ADR-22;
// macOS stays under Electron's userData. PANDIAN_USER_DATA_DIR (an isolated
// test or demo profile) keeps everything under that directory on every OS.
function dataPaths(app, platform = process.platform, env = process.env) {
  const isolated = Boolean(env.PANDIAN_USER_DATA_DIR);
  let root = path.join(app.getPath("userData"), "local");
  if (!isolated && platform === "linux") {
    const xdg = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null;
    root = path.join(xdg ?? path.join(app.getPath("home"), ".local", "share"), "Pandian", "local");
  } else if (!isolated && platform === "win32") {
    // Windows environment names are case-insensitive.
    const key = Object.keys(env).find((k) => k.toUpperCase() === "LOCALAPPDATA");
    if (key && env[key]) root = path.join(env[key], "Pandian", "local");
  }
  return {
    root,
    pgdata: path.join(root, "pgdata"),
    storage: path.join(root, "storage"),
    logs: path.join(root, "logs"),
    secretsFile: path.join(root, "secrets.json"),
  };
}

module.exports = {
  PORTS,
  FRONTEND_URL,
  GATEWAY_URL,
  BACKEND_URL,
  stackPaths,
  pgExe,
  dataPaths,
};
