// The MCP server over HTTP (/mcp, served as /api/mcp behind the API prefix).
// A real MCP client talks to the app on a loopback port; the Indian Kanoon
// libraries, the credential store and the database are mocked.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Response } from "express";

const TOKEN = "ik-http-secret-token";
const authState = vi.hoisted(() => ({ allowed: true, userId: "u1" }));
const rpc = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  matches: [] as unknown[],
}));
const lib = vi.hoisted(() => ({
  searchIndianKanoonCaseLaw: vi.fn(),
  verifyIndianKanoonCitations: vi.fn(),
}));

vi.mock("../../lib/supabase", () => ({
  createServerSupabase: vi.fn(() => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpc.calls.push({ name, args });
      return {
        data: { matches: rpc.matches, next_offset: null, coverage: {} },
        error: null,
      };
    },
  })),
}));
vi.mock("../../middleware/auth", () => ({
  requireAuth: (_req: unknown, res: Response, next: () => void) => {
    if (!authState.allowed) return void res.status(401).json({ detail: "Unauthorized" });
    res.locals.userId = authState.userId;
    res.locals.userEmail = `${authState.userId}@test.local`;
    next();
  },
  requireMfaIfEnrolled: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../lib/providerCredentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/providerCredentials")>()),
  getUserApiKeys: vi.fn(async () => ({ indiankanoon: TOKEN, firecrawl: "fc-key" })),
}));
vi.mock("../../lib/indiankanoon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/indiankanoon")>()),
  searchIndianKanoonCaseLaw: lib.searchIndianKanoonCaseLaw,
  verifyIndianKanoonCitations: lib.verifyIndianKanoonCitations,
}));

import { app } from "../../app";

let server: Server;
let url: URL;
beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.clearAllMocks();
  authState.allowed = true;
  authState.userId = "u1";
  rpc.calls = [];
  rpc.matches = [];
});

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(url));
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}
type ToolResult = { isError?: boolean; content: Array<{ text: string }> };
const call = (client: Client, name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }) as unknown as Promise<ToolResult>;
const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

const JSON_RPC_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

describe("tools over HTTP", () => {
  it("lists six tools: the five stdio tools and search_documents", async () => {
    const names = await withClient(async (c) => (await c.listTools()).tools.map((t) => t.name).sort());
    expect(names).toEqual([
      "case_search",
      "compare_passage",
      "compute_limitation",
      "lookup_citation",
      "map_statute_section",
      "search_documents",
    ]);
  });

  it("runs case_search with the signed-in user's keys, and returns no token", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [{ title: "A v B" }] });
    const result = await withClient((c) => call(c, "case_search", { query: "bail" }));
    expect(JSON.parse(textOf(result))).toEqual({ results: [{ title: "A v B" }] });
    expect(lib.searchIndianKanoonCaseLaw).toHaveBeenCalledWith(
      expect.objectContaining({ query: "bail", apiToken: TOKEN, firecrawlKey: "fc-key" }),
    );
    expect(textOf(result)).not.toContain(TOKEN);
  });

  it("runs lookup_citation and the statute tools", async () => {
    lib.verifyIndianKanoonCitations.mockResolvedValue({ results: [{ status: "ok" }] });
    await withClient(async (c) => {
      expect(JSON.parse(textOf(await call(c, "lookup_citation", { citations: ["(2020) 1 SCC 1"] })))).toEqual({
        results: [{ status: "ok" }],
      });
      const mapped = JSON.parse(textOf(await call(c, "map_statute_section", { act: "IPC", section: "302" })));
      expect(mapped.found).toBe(true);
    });
  });

  it("answers an upstream failure with fixed text, never the raw message or token", async () => {
    lib.searchIndianKanoonCaseLaw.mockRejectedValue(new Error(`boom ${TOKEN} at /srv/app.ts:1`));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await withClient((c) => call(c, "case_search", { query: "bail" }));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
  });

  it("rejects bad input as a tool error", async () => {
    const result = await withClient((c) => call(c, "case_search", { query: "" }));
    expect(result.isError).toBe(true);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });
});

describe("search_documents", () => {
  const match = {
    document_id: "d1",
    filename: "Lease.pdf",
    library_kind: "project",
    excerpt: "x".repeat(1000),
    start_char: 5,
  };

  it("searches as the signed-in user, and cannot name another", async () => {
    authState.userId = "alice";
    rpc.matches = [match];
    const result = await withClient((c) =>
      call(c, "search_documents", { query: "lease term", user_id: "bob", p_user_id: "bob" }),
    );
    const body = JSON.parse(textOf(result));
    expect(body.matches).toEqual([
      { document_id: "d1", title: "Lease.pdf", project_id: null, library_kind: "project", snippet: "x".repeat(300) },
    ]);
    expect(rpc.calls).toHaveLength(1);
    expect(rpc.calls[0]).toMatchObject({
      name: "find_document_text",
      args: { p_user_id: "alice", p_user_email: "alice@test.local", p_scope: "library" },
    });
    expect(JSON.stringify(rpc.calls[0]!.args)).not.toContain("bob");
  });

  it("searches one project through the same visibility-checked function", async () => {
    const project = "11111111-1111-4111-8111-111111111111";
    await withClient((c) => call(c, "search_documents", { query: "lease term", project_id: project, limit: 5 }));
    expect(rpc.calls[0]!.args).toMatchObject({ p_scope: "project", p_project_id: project, p_limit: 5 });
  });

  it("rejects a project id that is not a UUID without querying", async () => {
    const result = await withClient((c) =>
      call(c, "search_documents", { query: "lease term", project_id: "not-a-uuid" }),
    );
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });
});

describe("the HTTP surface", () => {
  it("answers 401 without a session", async () => {
    authState.allowed = false;
    const res = await request(app).post("/mcp").set(JSON_RPC_HEADERS).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });

  it("answers malformed JSON with a JSON-RPC parse error", async () => {
    const res = await request(app).post("/mcp").set(JSON_RPC_HEADERS).send("{not json");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error." }, id: null });
  });

  it.each(["get", "delete"] as const)("answers %s with 405: there is no session to resume", async (method) => {
    const res = await request(app)[method]("/mcp").set(JSON_RPC_HEADERS);
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe("POST");
  });

  it("answers an unknown method with a JSON-RPC error and no stack", async () => {
    const res = await request(app)
      .post("/mcp")
      .set(JSON_RPC_HEADERS)
      .send({ jsonrpc: "2.0", id: 7, method: "nope/nothing" });
    expect(JSON.stringify(res.body)).not.toMatch(/\bat \S+\.ts|node_modules/);
    expect(res.body.error?.code).toBe(-32601);
  });

  it("has its own rate limit lane, with standard headers", async () => {
    const res = await request(app).post("/mcp").set(JSON_RPC_HEADERS).send({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.headers["ratelimit-limit"] ?? res.headers["ratelimit"]).toBeDefined();
  });

  it("does not widen CORS for a foreign origin", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...JSON_RPC_HEADERS, origin: "https://evil.example" })
      .send({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
