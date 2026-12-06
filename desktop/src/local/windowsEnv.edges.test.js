const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { stackPaths, pgExe } = require("./config");
const { localEnvironment } = require("./environment");

const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant",
  AWS_SECRET_ACCESS_KEY: "aws",
  OPENAI_API_KEY: "sk-oa",
  SENTRY_DSN: "https://dsn",
};

function keysMatching(env, name) {
  return Object.keys(env).filter((k) => k.toUpperCase() === name.toUpperCase());
}

function assertNoUndefined(env) {
  for (const [k, v] of Object.entries(env)) {
    assert.equal(typeof v, "string", `${k} should be a string, got ${typeof v}`);
  }
}

test("win32: Path and PATH both inherited yield exactly one PATH key, first name wins", () => {
  const a = localEnvironment({}, { Path: "first", PATH: "second" }, "win32");
  assert.deepEqual(keysMatching(a, "PATH"), ["PATH"]);
  assert.equal(a.PATH, "first");
  const b = localEnvironment({}, { PATH: "second", Path: "first" }, "win32");
  assert.deepEqual(keysMatching(b, "PATH"), ["PATH"]);
  assert.equal(b.PATH, "second");
  // Same input, same output.
  assert.deepEqual(localEnvironment({}, { Path: "first", PATH: "second" }, "win32"), a);
  assertNoUndefined(a);
  assertNoUndefined(b);
});

test("win32: SystemRoot and SYSTEMROOT both inherited yield exactly one SystemRoot key", () => {
  const env = localEnvironment({}, { SystemRoot: "C:\\Windows", SYSTEMROOT: "D:\\Other" }, "win32");
  assert.deepEqual(keysMatching(env, "SYSTEMROOT"), ["SystemRoot"]);
  assert.equal(env.SystemRoot, "C:\\Windows");
  assertNoUndefined(env);
});

test("win32: lower-case systemroot is emitted as SystemRoot only", () => {
  const env = localEnvironment({}, { systemroot: "C:\\Windows" }, "win32");
  assert.deepEqual(keysMatching(env, "SYSTEMROOT"), ["SystemRoot"]);
  assert.equal(env.SystemRoot, "C:\\Windows");
});

test("overrides win over inherited values on win32 and darwin", () => {
  const win = localEnvironment({ PATH: "C:\\override", TEMP: "C:\\t2" }, { Path: "C:\\inherited", TEMP: "C:\\t1" }, "win32");
  assert.equal(win.PATH, "C:\\override");
  assert.equal(win.TEMP, "C:\\t2");
  assert.deepEqual(keysMatching(win, "PATH"), ["PATH"]);
  const mac = localEnvironment({ PATH: "/override" }, { PATH: "/usr/bin" }, "darwin");
  assert.equal(mac.PATH, "/override");
});

test("overrides can replace the fixed telemetry and dotenv values", () => {
  const env = localEnvironment({ SENTRY_DISABLED: "false", DOTENV_CONFIG_PATH: "x" }, {}, "win32");
  assert.equal(env.SENTRY_DISABLED, "false");
  assert.equal(env.DOTENV_CONFIG_PATH, "x");
});

test("win32: Windows-only variables absent from inherited produce no keys", () => {
  const env = localEnvironment({}, { Path: "C:\\Windows" }, "win32");
  for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "WINDIR", "COMSPEC", "PATHEXT", "SystemRoot", "SystemDrive", "HOME", "TMPDIR"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(env, key), false, `${key} should be absent`);
  }
  assertNoUndefined(env);
});

test("win32: empty inherited env produces only the fixed keys", () => {
  const env = localEnvironment({}, {}, "win32");
  assert.deepEqual(Object.keys(env).sort(), ["DOTENV_CONFIG_PATH", "NEXT_PUBLIC_SENTRY_DISABLED", "NEXT_TELEMETRY_DISABLED", "SENTRY_DISABLED"]);
});

test("win32: non-string inherited values are skipped", () => {
  const env = localEnvironment({}, { Path: undefined, APPDATA: 42, COMSPEC: null }, "win32");
  assert.equal("PATH" in env, false);
  assert.equal("APPDATA" in env, false);
  assert.equal("COMSPEC" in env, false);
  assertNoUndefined(env);
});

test("win32: an empty-string value is kept (it is still a string)", () => {
  const env = localEnvironment({}, { TZ: "" }, "win32");
  assert.equal(env.TZ, "");
});

test("non-win32 platforms drop Windows variables even when present", () => {
  const inherited = {
    PATH: "/usr/bin", USERPROFILE: "C:\\Users\\a", APPDATA: "a", LOCALAPPDATA: "l", PROGRAMDATA: "p",
    WINDIR: "w", COMSPEC: "c", PATHEXT: ".EXE", SystemRoot: "C:\\Windows", SystemDrive: "C:",
  };
  for (const platform of ["darwin", "linux"]) {
    const env = localEnvironment({}, inherited, platform);
    assert.equal(env.PATH, "/usr/bin");
    for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "WINDIR", "COMSPEC", "PATHEXT", "SystemRoot", "SystemDrive"]) {
      assert.equal(key in env, false, `${platform}: ${key} should be dropped`);
    }
  }
});

test("darwin: matching stays case-sensitive (lower-case home is not HOME)", () => {
  const env = localEnvironment({}, { home: "/x", HOME: "/Users/a" }, "darwin");
  assert.equal(env.HOME, "/Users/a");
  assert.equal("home" in env, false);
  assert.equal(localEnvironment({}, { home: "/x" }, "darwin").HOME, undefined);
});

test("darwin: inherited SYSTEMROOT still passes through (existing allow-list unchanged)", () => {
  const env = localEnvironment({}, { SYSTEMROOT: "x", SystemRoot: "y" }, "darwin");
  assert.equal(env.SYSTEMROOT, "x");
  assert.equal("SystemRoot" in env, false);
});

test("secrets never pass through on any platform, in any casing", () => {
  const lower = Object.fromEntries(Object.entries(SECRETS).map(([k, v]) => [k.toLowerCase(), v]));
  for (const platform of ["win32", "darwin", "linux"]) {
    const env = localEnvironment({}, { ...SECRETS, ...lower, PATH: "p" }, platform);
    for (const key of Object.keys(SECRETS)) {
      assert.deepEqual(keysMatching(env, key), [], `${platform}: ${key} leaked`);
    }
  }
});

test("pgExe on linux and darwin returns the name unchanged", () => {
  assert.equal(pgExe("initdb", "linux"), "initdb");
  assert.equal(pgExe("initdb.exe", "linux"), "initdb.exe");
  assert.equal(pgExe("pg_ctl", "darwin"), "pg_ctl");
  assert.equal(pgExe("", "linux"), "");
});

test("pgExe on win32 does not double an existing .exe suffix", () => {
  assert.equal(pgExe("initdb.exe", "win32"), "initdb.exe");
  assert.equal(pgExe("postgres.EXE", "win32"), "postgres.EXE");
});

test("pgExe on win32 with an empty name (characterization)", () => {
  assert.equal(pgExe("", "win32"), ".exe");
});

test("stackPaths on win32 joins a packaged resources path containing spaces", () => {
  const saved = process.resourcesPath;
  const resources = "C:\\Users\\A B\\AppData\\Local\\Pandian\\resources";
  process.resourcesPath = resources;
  try {
    const p = stackPaths({ isPackaged: true }, "win32");
    const base = path.join(resources, "local-stack");
    assert.equal(p.gotrue, path.join(base, "bin", "gotrue.exe"));
    assert.equal(p.postgrest, path.join(base, "bin", "postgrest.exe"));
    assert.equal(p.pgBin, path.join(base, "bin", "pg", "bin"));
    if (process.platform === "win32") {
      assert.equal(p.gotrue, "C:\\Users\\A B\\AppData\\Local\\Pandian\\resources\\local-stack\\bin\\gotrue.exe");
      assert.equal(p.postgrest, "C:\\Users\\A B\\AppData\\Local\\Pandian\\resources\\local-stack\\bin\\postgrest.exe");
    }
    // Only the two service binaries gain .exe.
    assert.equal(path.basename(p.gotrueMigrations), "gotrue-migrations");
    assert.equal(path.basename(p.bin), "bin");
  } finally {
    process.resourcesPath = saved;
  }
});

test("stackPaths defaults platform to process.platform", () => {
  const p = stackPaths({ isPackaged: false });
  const expected = process.platform === "win32" ? "gotrue.exe" : "gotrue";
  assert.equal(path.basename(p.gotrue), expected);
});
