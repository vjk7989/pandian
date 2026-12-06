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
