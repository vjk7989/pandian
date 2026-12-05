// The MCP endpoint's own rate limiter. Limits are read when app.ts loads, so
// this file sets small ones before importing it: MCP 3, general 2. Each test
// uses its own client IP (X-Forwarded-For, trusted for one proxy hop) so the
// buckets do not carry over between tests.
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Response } from "express";

vi.hoisted(() => {
  vi.stubEnv("RATE_LIMIT_MCP_MAX", "3");
  vi.stubEnv("RATE_LIMIT_GENERAL_MAX", "2");
});

vi.mock("../../lib/supabase", () => ({
  createServerSupabase: vi.fn(() => ({
    rpc: async () => ({ data: { matches: [], next_offset: null, coverage: {} }, error: null }),
  })),
}));
vi.mock("../../middleware/auth", () => ({
  requireAuth: (_req: unknown, res: Response, next: () => void) => {
    res.locals.userId = "u1";
    res.locals.userEmail = "u1@test.local";
    next();
  },
  requireMfaIfEnrolled: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../lib/providerCredentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/providerCredentials")>()),
  getUserApiKeys: vi.fn(async () => ({ indiankanoon: "ik-secret", firecrawl: "fc-secret" })),
}));

import { app } from "../../app";

afterAll(() => {
  vi.unstubAllEnvs();
});

const JSON_RPC = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
const mcp = (ip: string, path = "/mcp") =>
  request(app).post(path).set({ ...JSON_RPC, "x-forwarded-for": ip }).send(ping);
// Any non-MCP path goes through the general limiter; an unknown one is a 404.
const general = (ip: string) => request(app).get("/no-such-route").set("x-forwarded-for", ip);

describe("MCP rate limit", () => {
  it("serves up to the limit, then answers 429 with a fixed body and no stack", async () => {
    const ip = "10.0.0.1";
    for (let i = 0; i < 3; i++) expect((await mcp(ip)).status).toBe(200);
    const res = await mcp(ip);
    expect(res.status).toBe(429);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    // The body is the app's limiter body, not a JSON-RPC envelope: an MCP
    // client reports the HTTP status. It carries no stack or internals.
    expect(res.body).toEqual({ code: "rate_limited", detail: "Too many MCP requests. Please try again later." });
    expect(JSON.stringify(res.body)).not.toMatch(/\bat \S+\.(?:ts|js)|node_modules|Error/);
    expect(res.headers["retry-after"]).toBeDefined();
  });

  it("counts a request that is rejected later (malformed JSON) against the MCP lane", async () => {
    const ip = "10.0.0.5";
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post("/mcp").set({ ...JSON_RPC, "x-forwarded-for": ip }).send("{bad");
      expect(res.status).toBe(400);
    }
    expect((await mcp(ip)).status).toBe(429);
  });

  it("is not also counted by the general API limiter", async () => {
    const ip = "10.0.0.2";
    for (let i = 0; i < 3; i++) expect((await mcp(ip)).status).toBe(200);
    // General budget (2) untouched by the three MCP calls.
    expect((await general(ip)).status).toBe(404);
    expect((await general(ip)).status).toBe(404);
    expect((await general(ip)).status).toBe(429);
  });

  it("does not let the general limiter's exhaustion block MCP", async () => {
    const ip = "10.0.0.3";
    for (let i = 0; i < 3; i++) await general(ip);
    expect((await general(ip)).status).toBe(429);
    expect((await mcp(ip)).status).toBe(200);
  });

  it("keeps separate buckets per client address", async () => {
    for (let i = 0; i < 3; i++) await mcp("10.0.0.4");
    expect((await mcp("10.0.0.4")).status).toBe(429);
    expect((await mcp("10.0.0.40")).status).toBe(200);
  });

  it.each(["/mcp/", "/MCP"])("does not count %s against the general limiter", async (path) => {
    const ip = path === "/mcp/" ? "10.0.1.1" : "10.0.1.2";
    expect((await mcp(ip, path)).status).toBe(200);
    expect((await mcp(ip, path)).status).toBe(200);
    // Only the MCP lane was spent; the general budget of 2 is untouched.
    expect((await general(ip)).status).toBe(404); // not 429
  });
});
