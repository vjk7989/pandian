const test = require("node:test");
const assert = require("node:assert/strict");
const { localEnvironment } = require("./environment");

test("local services cannot inherit cloud keys, debug logging, or telemetry from the launcher", () => {
  const env = localEnvironment({ SUPABASE_SECRET_KEY: "per-install", API_BASE_URL: "http://localhost:42814" }, {
    HOME: "/Users/example", PATH: "/usr/bin", TMPDIR: "/tmp",
    OPENAI_API_KEY: "cloud-secret", SENTRY_DSN: "https://cloud.example",
    SUPABASE_SECRET_KEY: "cloud-db", OLLAMA_BASE_URL: "https://external.example",
    LOG_RAW_LLM_STREAM: "true", NODE_OPTIONS: "--require=/untrusted.js",
    HTTP_PROXY: "http://proxy.example", DOTENV_CONFIG_PATH: "/cloud/.env",
  });
  assert.equal(env.HOME, "/Users/example");
  assert.equal(env.SUPABASE_SECRET_KEY, "per-install");
  assert.equal(env.DOTENV_CONFIG_PATH, require("os").devNull);
  assert.equal(env.SENTRY_DISABLED, "true");
  assert.equal(env.NEXT_PUBLIC_SENTRY_DISABLED, "true");
  for (const key of ["OPENAI_API_KEY", "SENTRY_DSN", "OLLAMA_BASE_URL", "LOG_RAW_LLM_STREAM", "NODE_OPTIONS", "HTTP_PROXY"]) {
    assert.equal(env[key], undefined);
  }
});

test("win32 keeps Windows OS variables and matches names case-insensitively", () => {
  const env = localEnvironment({}, {
    Path: "C:\Windows", USERPROFILE: "C:\Users\a", AppData: "C:\a", LOCALAPPDATA: "C:\l",
    ProgramData: "C:\pd", windir: "C:\Windows", ComSpec: "cmd.exe", PATHEXT: ".EXE",
    SystemRoot: "C:\Windows", SystemDrive: "C:", OPENAI_API_KEY: "x",
  }, "win32");
  assert.equal(env.PATH, "C:\Windows");
  assert.equal(env.APPDATA, "C:\a");
  assert.equal(env.PROGRAMDATA, "C:\pd");
  assert.equal(env.WINDIR, "C:\Windows");
  assert.equal(env.COMSPEC, "cmd.exe");
  assert.equal(env.SystemRoot, "C:\Windows");
  assert.equal(env.SystemDrive, "C:");
  assert.equal(env.USERPROFILE, "C:\Users\a");
  assert.equal(env.LOCALAPPDATA, "C:\l");
  assert.equal(env.PATHEXT, ".EXE");
  assert.equal(env.OPENAI_API_KEY, undefined);
});

test("non-Windows ignores Windows variables and Path casing", () => {
  const env = localEnvironment({}, { Path: "x", USERPROFILE: "y", PATH: "/usr/bin" }, "darwin");
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.USERPROFILE, undefined);
});

test("DOTENV_CONFIG_PATH is the platform null device", () => {
  assert.equal(localEnvironment({}, {}, "win32").DOTENV_CONFIG_PATH, require("os").devNull);
});

test("win32 overrides replace inherited keys ignoring case, leaving one key", () => {
  const env = localEnvironment({ Path: "C:\override", systemroot: "D:\Win" }, { PATH: "C:\inherited", SystemRoot: "C:\Windows" }, "win32");
  assert.equal(env.PATH, "C:\override");
  assert.equal(env.SystemRoot, "D:\Win");
  assert.deepEqual(Object.keys(env).filter((k) => /^(path|systemroot)$/i.test(k)).sort(), ["PATH", "SystemRoot"]);
});
