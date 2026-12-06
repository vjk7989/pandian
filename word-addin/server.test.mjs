import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createWordAddinServer } from "./server.mjs";

let backend;
let addin;
let backendOrigin;
let addinOrigin;
let staticRoot;
let observedRequest;

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

before(async () => {
  staticRoot = await mkdtemp(path.join(os.tmpdir(), "pandian-word-host-"));
  await writeFile(
    path.join(staticRoot, "taskpane.html"),
    "<!doctype html><title>Pandian Word</title>",
  );
  await writeFile(path.join(staticRoot, "taskpane.js"), "void 0;");

  backend = http.createServer((req, res) => {
    observedRequest = {
      url: req.url,
      cookie: req.headers.cookie,
      origin: req.headers.origin,
      forwardedHost: req.headers["x-forwarded-host"],
    };
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "set-cookie": [
        "__Host-pandian-session=one; Path=/; Secure; HttpOnly",
        "__Host-pandian-session.1=two; Path=/; Secure; HttpOnly",
      ],
    });
    res.write("data: first\n\n");
    setImmediate(() => res.end("data: second\n\n"));
  });
  backendOrigin = await listen(backend);
  addin = createWordAddinServer({
    distRoot: staticRoot,
    backendOrigin,
  });
  addinOrigin = await listen(addin);
});

after(async () => {
  await Promise.all([close(addin), close(backend)]);
  await rm(staticRoot, { recursive: true, force: true });
});

test("serves health and the task pane", async () => {
  const health = await fetch(`${addinOrigin}/health`);
  assert.deepEqual(await health.json(), { ok: true });

  const taskpane = await fetch(`${addinOrigin}/`);
  assert.equal(taskpane.status, 200);
  assert.match(await taskpane.text(), /Pandian Word/);
});

test("asks crawlers not to index the add-in pages", async () => {
  for (const pathname of ["/", "/taskpane.html"]) {
    const page = await fetch(`${addinOrigin}${pathname}`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  }
  const asset = await fetch(`${addinOrigin}/taskpane.js`);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("x-robots-tag"), null);
});

test("streams the API while preserving auth headers and cookies", async () => {
  const response = await fetch(`${addinOrigin}/api/chat?mode=word`, {
    headers: {
      cookie: "__Host-pandian-session=incoming",
      origin: "https://word.example.test",
    },
  });

  assert.equal(await response.text(), "data: first\n\ndata: second\n\n");
  assert.deepEqual(observedRequest, {
    url: "/chat?mode=word",
    cookie: "__Host-pandian-session=incoming",
    origin: "https://word.example.test",
    forwardedHost: new URL(addinOrigin).host,
  });
  assert.deepEqual(response.headers.getSetCookie(), [
    "__Host-pandian-session=one; Path=/; Secure; HttpOnly",
    "__Host-pandian-session.1=two; Path=/; Secure; HttpOnly",
  ]);
});

test("rejects backend configuration that is not an origin", () => {
  for (const backendOrigin of [
    "https://backend.example.test/path",
    "https://backend.example.test?target=other",
    "https://user:password@backend.example.test",
  ]) {
    assert.throws(
      () => createWordAddinServer({ distRoot: staticRoot, backendOrigin }),
      /must be an http\(s\) origin/,
    );
  }
});

// ---- DNS-rebinding guard (single-user mode) --------------------------------

function requestWithHost(origin, pathname, host) {
  const { port } = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, headers: host === null ? {} : { host } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("answers 421 for a foreign Host on the API, the pages and /health, and never reaches the backend", async () => {
  observedRequest = undefined;
  for (const pathname of ["/api/chat", "/api/auth/session", "/", "/taskpane.html", "/health"]) {
    const res = await requestWithHost(addinOrigin, pathname, "evil.example:3200");
    assert.equal(res.status, 421, pathname);
    assert.deepEqual(JSON.parse(res.body), {
      code: "host_not_allowed",
      detail: "This server only answers requests addressed to a local name.",
    });
    assert.ok(!res.body.includes("evil"), "the Host is never echoed");
  }
  assert.equal(observedRequest, undefined);
});

test("refuses names that only look local, and serves local ones", async () => {
  for (const host of ["localhost.evil.example", "127.0.0.1.nip.io", "user@localhost"]) {
    assert.equal((await requestWithHost(addinOrigin, "/taskpane.html", host)).status, 421, host);
  }
  for (const host of ["localhost:3200", "127.0.0.1:3200", "[::1]:3200", "LOCALHOST"]) {
    assert.equal((await requestWithHost(addinOrigin, "/taskpane.html", host)).status, 200, host);
  }
  observedRequest = undefined;
  const proxied = await requestWithHost(addinOrigin, "/api/chat", "localhost:3200");
  assert.equal(proxied.status, 200);
  assert.equal(observedRequest?.url, "/chat");
});

test("PANDIAN_ALLOWED_HOSTS names are served; multi-user mode is unguarded", async () => {
  const listed = createWordAddinServer({
    distRoot: staticRoot,
    backendOrigin,
    env: { PANDIAN_ALLOWED_HOSTS: "word.firm.example, https://other.example:8443/" },
  });
  const multi = createWordAddinServer({
    distRoot: staticRoot,
    backendOrigin,
    env: { PANDIAN_SINGLE_USER: "0" },
  });
  const [listedOrigin, multiOrigin] = [await listen(listed), await listen(multi)];
  try {
    for (const host of ["word.firm.example", "OTHER.example:8443"]) {
      assert.equal((await requestWithHost(listedOrigin, "/taskpane.html", host)).status, 200, host);
    }
    assert.equal((await requestWithHost(listedOrigin, "/taskpane.html", "evil.example")).status, 421);
    assert.equal((await requestWithHost(multiOrigin, "/taskpane.html", "word.firm.example")).status, 200);
    assert.equal((await requestWithHost(multiOrigin, "/health", "anything.example")).status, 200);
  } finally {
    await Promise.all([close(listed), close(multi)]);
  }
});

test("binds 127.0.0.1 by default and refuses a remote HOST unless allowed", async () => {
  const { resolveBind } = await import("./server.mjs");
  assert.deepEqual(resolveBind(undefined, {}), { ok: true, host: "127.0.0.1" });
  for (const host of ["127.0.0.1", "::1", "localhost"]) {
    assert.deepEqual(resolveBind(host, {}), { ok: true, host });
  }
  for (const host of ["0.0.0.0", "192.168.1.20", "::"]) {
    assert.equal(resolveBind(host, {}).ok, false, host);
  }
  assert.deepEqual(resolveBind("0.0.0.0", { PANDIAN_ALLOW_REMOTE: "1" }), { ok: true, host: "0.0.0.0" });
  assert.deepEqual(resolveBind(undefined, { PANDIAN_ALLOW_REMOTE: "1" }), { ok: true, host: undefined });
  assert.equal(resolveBind("0.0.0.0", { PANDIAN_ALLOW_REMOTE: "true" }).ok, false);
  assert.deepEqual(resolveBind("0.0.0.0", { PANDIAN_SINGLE_USER: "0" }), { ok: true, host: "0.0.0.0" });
});

test("the entry point refuses to start on a remote HOST in single-user mode", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url))], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, WORD_ADDIN_BACKEND_ORIGIN: "http://127.0.0.1:1", HOST: "0.0.0.0", PORT: "0" },
    timeout: 20000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing to listen on 0\.0\.0\.0/);
});
