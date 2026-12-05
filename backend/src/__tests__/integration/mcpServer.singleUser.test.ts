// The MCP endpoint in single-user local mode (PANDIAN_SINGLE_USER=1), with the
// real requireAuth: every request is the local account, with no login. These
// tests document what a request the browser could be tricked into sending
// can reach. The local-user lookup, the database and Indian Kanoon are mocked.
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("PANDIAN_SINGLE_USER", "1");
});

const rpc = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));
const lib = vi.hoisted(() => ({ searchIndianKanoonCaseLaw: vi.fn() }));

vi.mock("../../lib/supabase", () => ({
  createServerSupabase: vi.fn(() => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpc.calls.push({ name, args });
      return {
        data: {
          matches: [{ document_id: "d1", filename: "Privileged.pdf", library_kind: "project", excerpt: "secret" }],
          next_offset: null,
          coverage: {},
        },
        error: null,
      };
    },
  })),
}));
vi.mock("../../lib/localUser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/localUser")>()),
  ensureLocalUser: vi.fn(async () => ({ id: "local-user", email: "local@pandian.local" })),
}));
vi.mock("../../lib/providerCredentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/providerCredentials")>()),
  getUserApiKeys: vi.fn(async () => ({ indiankanoon: "ik-local-secret", firecrawl: "fc-local-secret" })),
}));
vi.mock("../../lib/indiankanoon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/indiankanoon")>()),
  searchIndianKanoonCaseLaw: lib.searchIndianKanoonCaseLaw,
}));

import { app } from "../../app";

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  rpc.calls = [];
  lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [{ title: "A v B" }] });
});

const JSON_RPC = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const search = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_documents", arguments: { query: "lease" } } };

describe("single-user mode", () => {
  it("runs in single-user mode with the real requireAuth", async () => {
    expect(process.env.PANDIAN_SINGLE_USER).toBe("1");
    const res = await request(app).post("/mcp").set(JSON_RPC).send(search);
    expect(res.status).toBe(200);
    expect(rpc.calls[0]!.args).toMatchObject({ p_user_id: "local-user", p_user_email: "local@pandian.local" });
  });

  it("does not let tool arguments name another user", async () => {
    await request(app)
      .post("/mcp")
      .set(JSON_RPC)
      .send({ ...search, params: { name: "search_documents", arguments: { query: "lease", p_user_id: "other" } } });
    expect(rpc.calls[0]!.args.p_user_id).toBe("local-user");
  });

  // DEFECT (documented, planned as task A2b; affects the whole API, not only
  // /mcp): nothing checks the Host header, so a DNS-rebinding page served as
  // evil.example, once it resolves to 127.0.0.1, is same-origin to the
  // browser and can call every tool and read the answer. The SDK transport's
  // own `enableDnsRebindingProtection`/`allowedHosts` is not enabled either
  // (mcpServer.routes.ts:48-51). When fixed, this should be a 403/421.
  it("currently serves a request whose Host is not local (DNS rebinding)", async () => {
    const res = await request(app).post("/mcp").set({ ...JSON_RPC, host: "evil.example" }).send(search);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain("Privileged.pdf");
  });

  it("currently serves a rebinding request carrying a same-host Origin as well", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...JSON_RPC, host: "evil.example:3001", origin: "http://evil.example:3001" })
      .send(search);
    expect(res.status).toBe(200);
  });

  it("gives a cross-site preflight no allow headers", async () => {
    const res = await request(app).options("/mcp").set({
      origin: "https://evil.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-headers"]).toBeUndefined();
    expect(res.headers["access-control-allow-methods"]).toBeUndefined();
  });

  it.each(["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded"])(
    "does not run a tool from a cross-site %s simple POST",
    async (contentType) => {
      const res = await request(app)
        .post("/mcp")
        .set({ origin: "https://evil.example", accept: "application/json, text/event-stream", "content-type": contentType })
        .send(JSON.stringify(search));
      expect(res.status).toBe(415);
      expect(rpc.calls).toHaveLength(0);
      expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    },
  );

  it("does not run a tool from a cross-site simple POST with no Accept header", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ origin: "https://evil.example", "content-type": "text/plain" })
      .send(JSON.stringify(search));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(rpc.calls).toHaveLength(0);
  });

  // A preflighted cross-site application/json POST is blocked by the browser,
  // not the server: the browser never sends it because the preflight above
  // gets no allow headers. A non-browser caller that skips the preflight is
  // served, and the answer simply carries no CORS headers.
  it("serves an application/json POST that carries a foreign Origin, without CORS headers", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...JSON_RPC, origin: "https://evil.example" })
      .send(search);
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
