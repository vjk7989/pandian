const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { stackPaths, pgExe } = require("./config");

const app = { isPackaged: false };

test("stackPaths uses .exe service binaries on win32", () => {
  const p = stackPaths(app, "win32");
  assert.equal(path.basename(p.gotrue), "gotrue.exe");
  assert.equal(path.basename(p.postgrest), "postgrest.exe");
});

test("stackPaths keeps plain binary names on darwin and linux", () => {
  for (const platform of ["darwin", "linux"]) {
    const p = stackPaths(app, platform);
    assert.equal(path.basename(p.gotrue), "gotrue");
    assert.equal(path.basename(p.postgrest), "postgrest");
  }
});

test("pgExe appends .exe only on win32", () => {
  assert.equal(pgExe("initdb", "win32"), "initdb.exe");
  assert.equal(pgExe("pg_ctl", "darwin"), "pg_ctl");
  assert.equal(pgExe("postgres", "linux"), "postgres");
});

test("dataPaths: linux uses XDG_DATA_HOME, else ~/.local/share; macOS and Windows stay under userData", () => {
  const { dataPaths } = require("./config");
  const app = { getPath: (name) => (name === "home" ? "/home/sam" : "/userdata") };
  const under = (root) => ({
    root, pgdata: path.join(root, "pgdata"), storage: path.join(root, "storage"),
    logs: path.join(root, "logs"), secretsFile: path.join(root, "secrets.json"),
  });
  const xdg = path.resolve("/xdg");
  assert.deepEqual(dataPaths(app, "linux", { XDG_DATA_HOME: xdg }), under(path.join(xdg, "Pandian", "local")));
  const fallback = under(path.join("/home/sam", ".local", "share", "Pandian", "local"));
  assert.deepEqual(dataPaths(app, "linux", {}), fallback);
  assert.deepEqual(dataPaths(app, "linux", { XDG_DATA_HOME: "" }), fallback, "empty XDG falls back");
  assert.deepEqual(dataPaths(app, "linux", { XDG_DATA_HOME: "relative/dir" }), fallback, "relative XDG is ignored");
  for (const platform of ["darwin", "win32"]) {
    assert.deepEqual(dataPaths(app, platform, { XDG_DATA_HOME: xdg }), under(path.join("/userdata", "local")));
  }
});

test("dataPaths: win32 uses %LOCALAPPDATA% (any casing), falling back to userData", () => {
  const { dataPaths } = require("./config");
  const app = { getPath: () => path.resolve("/roaming/Pandian") };
  const local = path.resolve("/local-app-data");
  const want = path.join(local, "Pandian", "local");
  for (const name of ["LOCALAPPDATA", "LocalAppData", "localappdata"]) {
    const paths = dataPaths(app, "win32", { [name]: local });
    assert.equal(paths.root, want, name);
    assert.equal(paths.logs, path.join(want, "logs"));
    assert.equal(paths.secretsFile, path.join(want, "secrets.json"));
  }
  const roaming = path.join(path.resolve("/roaming/Pandian"), "local");
  assert.equal(dataPaths(app, "win32", {}).root, roaming, "unset falls back to userData");
  assert.equal(dataPaths(app, "win32", { LOCALAPPDATA: "" }).root, roaming, "empty falls back to userData");
  assert.equal(dataPaths(app, "darwin", { LOCALAPPDATA: local }).root, roaming, "macOS ignores LOCALAPPDATA");
});

test("dataPaths: PANDIAN_USER_DATA_DIR keeps everything under userData on every OS", () => {
  const { dataPaths } = require("./config");
  const app = { getPath: (name) => (name === "home" ? "/home/sam" : path.resolve("/profile")) };
  const env = { PANDIAN_USER_DATA_DIR: path.resolve("/profile"), LOCALAPPDATA: path.resolve("/lad"), XDG_DATA_HOME: path.resolve("/xdg") };
  for (const platform of ["win32", "linux", "darwin"]) {
    assert.equal(dataPaths(app, platform, env).root, path.join(path.resolve("/profile"), "local"), platform);
  }
});
