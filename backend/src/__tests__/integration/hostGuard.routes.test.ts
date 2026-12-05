import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { app } from "../../app";

// DNS rebinding: a hostile site whose name resolves to 127.0.0.1 reaches this
// server with its own name in Host. In single-user mode (every request is the
// local user) such a request must not get an answer.

afterEach(() => vi.unstubAllEnvs());

describe("host guard on the real app", () => {
  it.each(["/api/auth/session", "/auth/session", "/mcp"])(
    "answers 421 host_not_allowed for Host evil.example on %s",
    async (path) => {
      vi.stubEnv("PANDIAN_SINGLE_USER", "1");
      const res = await request(app).get(path).set("Host", "evil.example:3001");
      expect(res.status).toBe(421);
      expect(res.body).toEqual({
        code: "host_not_allowed",
        detail: "This server only answers requests addressed to a local name.",
      });
      expect(JSON.stringify(res.body)).not.toContain("evil");
    },
  );

  it("refuses a request with no usable Host header", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app).get("/api/auth/session").set("Host", "");
    expect(res.status).toBe(421);
  });

  it("does not trust X-Forwarded-Host", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app)
      .get("/api/auth/session")
      .set("Host", "evil.example")
      .set("X-Forwarded-Host", "localhost");
    expect(res.status).toBe(421);
  });

  it.each(["localhost:3001", "127.0.0.1:3001", "[::1]:3001"])(
    "lets Host %s through to the app",
    async (host) => {
      vi.stubEnv("PANDIAN_SINGLE_USER", "1");
      const res = await request(app).get("/definitely-not-a-route").set("Host", host);
      expect(res.status).not.toBe(421);
    },
  );

  it("does not guard multi-user mode", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    const res = await request(app).get("/definitely-not-a-route").set("Host", "evil.example");
    expect(res.status).not.toBe(421);
  });
});
