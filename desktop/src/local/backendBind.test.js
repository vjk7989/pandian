const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// The desktop backend runs in single-user mode (no login), so it must listen
// on loopback only. The supervisor spawns it with an explicit env; read that
// spawn block from source, since starting the stack needs Postgres et al.
const source = fs.readFileSync(path.join(__dirname, "supervisor.js"), "utf8");

function backendSpawnBlock() {
  const start = source.indexOf('spawnService("backend"');
  assert.ok(start > -1, "supervisor spawns the backend service");
  // The env object closes at the first "}, }" pair after the spawn call; take
  // up to the next spawnService call as a generous bound.
  const next = source.indexOf("spawnService(", start + 1);
  return source.slice(start, next > -1 ? next : undefined);
}

test("the desktop backend is spawned with HOST 127.0.0.1", () => {
  const block = backendSpawnBlock();
  const hosts = [...block.matchAll(/\bHOST:\s*("[^"]*"|'[^']*'|[^,\n]+)/g)].map((m) => m[1]);
  assert.deepEqual(hosts, ['"127.0.0.1"']);
});

test("the desktop backend does not opt out of the loopback bind or single-user mode", () => {
  const block = backendSpawnBlock();
  assert.doesNotMatch(block, /PANDIAN_ALLOW_REMOTE/);
  assert.doesNotMatch(block, /PANDIAN_SINGLE_USER:\s*["']0["']/);
});

test("localEnvironment does not leak a parent PANDIAN_ALLOW_REMOTE or HOST into children", () => {
  const { localEnvironment } = require("./environment");
  const env = localEnvironment({ HOST: "127.0.0.1" }, {
    PATH: "/bin",
    HOST: "0.0.0.0",
    PANDIAN_ALLOW_REMOTE: "1",
    PANDIAN_SINGLE_USER: "0",
  });
  assert.equal(env.HOST, "127.0.0.1");
  assert.equal(env.PANDIAN_ALLOW_REMOTE, undefined);
  assert.equal(env.PANDIAN_SINGLE_USER, undefined);
});
