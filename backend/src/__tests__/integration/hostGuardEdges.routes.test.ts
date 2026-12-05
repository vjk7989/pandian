import { once } from "node:events";
import type { AddressInfo } from "node:net";
import net from "node:net";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";

// Sentry must never hear about a refused Host: spy on the SDK's capture calls.
const sentry = vi.hoisted(() => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureException: sentry.captureException,
  captureMessage: sentry.captureMessage,
}));

import { app } from "../../app";

// Edge cases for the DNS-rebinding guard on the real app (A2b): ordering
// against CORS and the body parsers, every path, and wire-level Host forms
// that supertest cannot produce (raw sockets on a loopback listener).

const REFUSED = {
  code: "host_not_allowed",
  detail: "This server only answers requests addressed to a local name.",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("guard ordering on the real app", () => {
  it.each([
    ["GET", "/health"],
    ["GET", "/manifest-signing-key"],
    ["GET", "/models"],
    ["GET", "/user/mcp-connectors"],
    ["GET", "/mcp"],
    ["GET", "/download/anything"],
    ["GET", "/api/health"],
    ["GET", "/"],
    ["DELETE", "/projects/1"],
    ["PATCH", "/user/memory"],
    ["PUT", "/workflows/1"],
    ["HEAD", "/health"],
  ])("%s %s with a foreign Host is 421", async (method, path) => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const agent = request(app) as unknown as Record<string, (p: string) => request.Test>;
    const res = await agent[method.toLowerCase()](path).set("Host", "evil.example");
    expect(res.status).toBe(421);
    if (method !== "HEAD") expect(res.body).toEqual(REFUSED);
  });

  it("an OPTIONS preflight from a rebinding origin gets 421 and no CORS headers", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app)
      .options("/chat")
      .set("Host", "evil.example:3001")
      .set("Origin", "http://localhost:3000") // even an allowed origin
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type");
    expect(res.status).toBe(421);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("runs before the JSON body parser: malformed JSON is 421, not 400", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app)
      .post("/chat")
      .set("Host", "evil.example")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(421);
    expect(res.body).toEqual(REFUSED);
  });

  it("runs before the tool-result body parser and the rate limiters", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app)
      .post("/auth/login")
      .set("Host", "evil.example")
      .set("Content-Type", "application/json")
      .send("{");
    expect(res.status).toBe(421);
    expect(res.headers["ratelimit-limit"]).toBeUndefined();
    expect(res.headers["ratelimit-policy"]).toBeUndefined();
  });

  it("a local Host with the same malformed body reaches the parser (control)", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app)
      .post("/chat")
      .set("Host", "localhost:3001")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).not.toBe(421);
  });

  it("applies under API_PATH_PREFIX too (the guard runs before prefix stripping)", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app).get("/api/auth/session").set("Host", "localhost.evil.example");
    expect(res.status).toBe(421);
  });

  it("never reports a refusal to Sentry and never writes console.error", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    sentry.captureException.mockClear();
    sentry.captureMessage.mockClear();
    for (const host of ["evil.example", "evil.localhost", "[::2]:3001"]) {
      const res = await request(app).get("/health").set("Host", host);
      expect(res.status).toBe(421);
    }
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(sentry.captureMessage).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each(["localhost", "LOCALHOST:3001", "localhost.:3001", "127.0.0.1:43111", "[::1]", "::1"])(
    "/health answers 200 for local Host %s (desktop/compose probes)",
    async (host) => {
      vi.stubEnv("PANDIAN_SINGLE_USER", "1");
      const res = await request(app).get("/health").set("Host", host);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
    },
  );

  it("/health answers 200 for the Compose service name once it is listed", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "backend");
    const res = await request(app).get("/health").set("Host", "backend:3001");
    expect(res.status).toBe(200);
  });

  it("the Compose service name is refused when not listed (the compose setting is load-bearing)", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app).get("/health").set("Host", "backend:3001");
    expect(res.status).toBe(421);
  });

  it("multi-user mode serves any Host on every path", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    const res = await request(app).get("/health").set("Host", "evil.example");
    expect(res.status).toBe(200);
  });
});

describe("wire-level Host forms (raw HTTP on a loopback listener)", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function raw(lines: string[]): Promise<{ status: number; text: string }> {
    const socket = net.connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.end(`${lines.join("\r\n")}\r\n\r\n`);
    let text = "";
    socket.setEncoding("utf8");
    for await (const chunk of socket) text += chunk;
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(text)?.[1] ?? 0);
    return { status, text };
  }

  function singleUser() {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  }

  it("HTTP/1.0 with no Host header reaches the app and gets 421", async () => {
    singleUser();
    const { status, text } = await raw(["GET /health HTTP/1.0"]);
    expect(status).toBe(421);
    expect(text).toContain("host_not_allowed");
  });

  it("HTTP/1.1 with no Host header is refused by Node (400) before the app", async () => {
    singleUser();
    const { status } = await raw(["GET /health HTTP/1.1", "Connection: close"]);
    expect(status).toBe(400);
  });

  it("an empty Host header is 421", async () => {
    singleUser();
    const { status } = await raw(["GET /health HTTP/1.1", "Host: ", "Connection: close"]);
    expect(status).toBe(421);
  });

  it("a foreign Host never leaks into the 421 body or headers", async () => {
    singleUser();
    const { status, text } = await raw([
      "GET /health HTTP/1.1",
      "Host: rebind-marker.evil.example",
      "Connection: close",
    ]);
    expect(status).toBe(421);
    expect(text).not.toContain("rebind-marker");
  });

  it("duplicate Host headers: the first one wins in Node, so evil-first is refused", async () => {
    singleUser();
    const { status } = await raw([
      "GET /health HTTP/1.1",
      "Host: evil.example",
      "Host: localhost",
      "Connection: close",
    ]);
    // Node keeps the first Host value and discards the rest.
    expect(status).toBe(421);
  });

  it("duplicate Host headers with localhost first: documented behavior (not a browser-reachable form)", async () => {
    singleUser();
    const { status } = await raw([
      "GET /health HTTP/1.1",
      "Host: localhost",
      "Host: evil.example",
      "Connection: close",
    ]);
    // Node discards duplicate Host values (first wins), so this is served.
    // A browser cannot send two Host headers, so DNS rebinding cannot use it.
    expect(status).toBe(200);
  });

  it("absolute-form request line with a local Host: Host wins and the path still routes", async () => {
    singleUser();
    const { status } = await raw([
      "GET http://evil.example/health HTTP/1.1",
      "Host: localhost",
      "Connection: close",
    ]);
    // Node keeps req.headers.host = localhost and Express routes the absolute
    // URL by its pathname. Browsers only send absolute-form to a proxy, never
    // to an origin server, so a rebinding page cannot produce this request.
    expect(status).toBe(200);
  });

  it("absolute-form request line naming localhost cannot launder a foreign Host", async () => {
    singleUser();
    const { status } = await raw([
      "GET http://localhost:3001/health HTTP/1.1",
      "Host: evil.example",
      "Connection: close",
    ]);
    expect(status).toBe(421);
  });

  it.each([
    "evil.localhost",
    "localhost.evil.example",
    "LOCALHOST.EVIL.EXAMPLE.",
    "127.0.0.1.nip.io:3001",
    "[::ffff:127.0.0.1]",
  ])("Host %s on the wire is 421", async (host) => {
    singleUser();
    const { status } = await raw(["GET /health HTTP/1.1", `Host: ${host}`, "Connection: close"]);
    expect(status).toBe(421);
  });

  it.each(["localhost:", "127.0.0.1:99999", "[::1]:3001", "Localhost."])(
    "Host %s on the wire is served",
    async (host) => {
      singleUser();
      const { status } = await raw(["GET /health HTTP/1.1", `Host: ${host}`, "Connection: close"]);
      expect(status).toBe(200);
    },
  );

  it("an SSE-style request (Accept: text/event-stream) from a foreign Host is 421", async () => {
    singleUser();
    const { status, text } = await raw([
      "POST /chat HTTP/1.1",
      "Host: evil.example",
      "Accept: text/event-stream",
      "Content-Type: application/json",
      "Content-Length: 2",
      "Connection: close",
      "",
      "{}",
    ]);
    expect(status).toBe(421);
    expect(text).not.toContain("text/event-stream");
  });

  it("a WebSocket upgrade from a foreign Host does not get 101", async () => {
    singleUser();
    const { status } = await raw([
      "GET /chat HTTP/1.1",
      "Host: evil.example",
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version: 13",
    ]);
    // No upgrade handler exists; Node closes upgrade requests without one
    // (status 0) or the guard answers 421. Never 101.
    expect(status).not.toBe(101);
  });
});
