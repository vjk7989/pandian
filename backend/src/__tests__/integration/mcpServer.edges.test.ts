// Edge cases for the MCP server over HTTP (/mcp): input bounds for
// search_documents, body/batch/notification handling, cross-site request
// shapes, and isolation between two users calling in parallel. Multi-user
// mode (the vitest default, PANDIAN_SINGLE_USER=0): the auth middleware is
// mocked to take the user from an `x-test-user` header, so two clients can be
// two different accounts. Indian Kanoon, the credential store and the database
// are mocked.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const KEYS = vi.hoisted(
  () =>
    ({
      alice: { indiankanoon: "ik-alice-secret", firecrawl: "fc-alice-secret" },
      bob: { indiankanoon: "ik-bob-secret", firecrawl: "fc-bob-secret" },
    }) as Record<string, { indiankanoon?: string; firecrawl?: string }>,
);
const rpc = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  result: (_args: Record<string, unknown>): { data: unknown; error: unknown } => ({
    data: { matches: [], next_offset: null, coverage: {} },
    error: null,
  }),
}));
const lib = vi.hoisted(() => ({
  searchIndianKanoonCaseLaw: vi.fn(),
  verifyIndianKanoonCitations: vi.fn(),
}));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

vi.mock("../../lib/supabase", () => ({
  createServerSupabase: vi.fn(() => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpc.calls.push({ name, args });
      return rpc.result(args);
    },
  })),
}));
vi.mock("../../middleware/auth", () => ({
  requireAuth: (req: Request, res: Response, next: () => void) => {
    const user = req.headers["x-test-user"];
    if (typeof user !== "string" || !user) return void res.status(401).json({ detail: "Unauthorized" });
    res.locals.userId = user;
    res.locals.userEmail = `${user}@test.local`;
    next();
  },
  requireMfaIfEnrolled: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../lib/providerCredentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/providerCredentials")>()),
  // Alice's key lookup is slower than Bob's, so parallel requests interleave.
  getUserApiKeys: vi.fn(async (userId: string) => {
    await sleep(userId === "alice" ? 40 : 5);
    return KEYS[userId] ?? {};
  }),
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
  rpc.calls = [];
  rpc.result = () => ({ data: { matches: [], next_offset: null, coverage: {} }, error: null });
  lib.searchIndianKanoonCaseLaw.mockImplementation(async (args: { apiToken?: string }) => ({
    results: [{ title: `seen ${String(args.apiToken)}` }],
  }));
});

async function withClient<T>(user: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers: { "x-test-user": user } } }),
  );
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

const HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "x-test-user": "alice",
};
const toolCall = (id: number, name: string, args: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});
const STACK = /\bat \S+\.(?:ts|js)|node_modules|Error:/;

// --- AC 4: search_documents bounds --------------------------------------

describe("search_documents input bounds", () => {
  const search = (args: Record<string, unknown>) =>
    withClient("alice", (c) => call(c, "search_documents", args));

  it.each([
    ["empty", ""],
    ["one character", "a"],
    ["whitespace around one character", "   a   "],
    ["501 characters", "q".repeat(501)],
  ])("rejects a %s query without querying the database", async (_label, query) => {
    const result = await search({ query });
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });

  it.each([
    ["two characters", "ab", "ab"],
    ["500 characters", "q".repeat(500), "q".repeat(500)],
    ["surrounding whitespace (trimmed)", "  lease  ", "lease"],
  ])("accepts a %s query", async (_label, query, sent) => {
    const result = await search({ query });
    expect(result.isError).toBeFalsy();
    expect(rpc.calls).toHaveLength(1);
    expect(rpc.calls[0]!.args.p_query).toBe(sent);
  });

  it("passes a Devanagari query through unchanged", async () => {
    const query = "धारा ३०२ भारतीय दंड संहिता";
    rpc.result = () => ({
      data: {
        matches: [
          { document_id: "d1", filename: "आदेश.pdf", library_kind: "project", excerpt: "धारा ३०२ के अंतर्गत" },
        ],
        next_offset: null,
        coverage: {},
      },
      error: null,
    });
    const body = JSON.parse(textOf(await search({ query })));
    expect(rpc.calls[0]!.args.p_query).toBe(query);
    expect(body.matches[0]).toMatchObject({ title: "आदेश.pdf", snippet: "धारा ३०२ के अंतर्गत" });
  });

  it.each([0, -1, 21, 1.5, 1e9, Number.MAX_SAFE_INTEGER + 1])("rejects limit %s", async (limit) => {
    const result = await search({ query: "lease", limit });
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });

  it("rejects a limit sent as a string", async () => {
    const result = await search({ query: "lease", limit: "5" });
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });

  it.each([1, 20])("accepts limit %s (both ends of 1..20)", async (limit) => {
    await search({ query: "lease", limit });
    expect(rpc.calls[0]!.args.p_limit).toBe(limit);
  });

  it("defaults the limit to 10 when omitted", async () => {
    await search({ query: "lease" });
    expect(rpc.calls[0]!.args.p_limit).toBe(10);
  });

  it.each([
    ["not a uuid", "not-a-uuid"],
    ["empty string", ""],
    ["a SQL fragment", "' or 1=1 --"],
    ["a uuid with trailing text", "11111111-1111-4111-8111-111111111111x"],
  ])("rejects a project_id that is %s without querying", async (_label, project_id) => {
    const result = await search({ query: "lease", project_id });
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });

  it("rejects a null project_id rather than treating it as library scope", async () => {
    const result = await search({ query: "lease", project_id: null });
    expect(result.isError).toBe(true);
    expect(rpc.calls).toHaveLength(0);
  });

  it("asks the database as the caller for another user's project, and returns nothing it does not get back", async () => {
    // The SQL function is the gate: it only returns rows the caller may see.
    // Here it returns none for a project the caller does not belong to.
    const bobsProject = "22222222-2222-4222-8222-222222222222";
    const body = JSON.parse(textOf(await search({ query: "lease", project_id: bobsProject })));
    expect(rpc.calls[0]!.args).toMatchObject({
      p_user_id: "alice",
      p_user_email: "alice@test.local",
      p_scope: "project",
      p_project_id: bobsProject,
    });
    expect(body).toEqual({ matches: [], more: false });
  });

  it("answers a database failure with fixed text, never the raw error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    rpc.result = () => ({
      data: null,
      error: { message: "permission denied for project 22222222 at /srv/db.ts:9", code: "42501" },
    });
    const result = await search({ query: "lease", project_id: "22222222-2222-4222-8222-222222222222" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
  });

  it("answers a malformed database row with fixed text (excerpt missing)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.result = () => ({
      data: { matches: [{ document_id: "d1", filename: "a.pdf", library_kind: "x" }], next_offset: null, coverage: {} },
      error: null,
    });
    const result = await search({ query: "lease" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
  });
});

describe("search_documents output", () => {
  const row = (excerpt: string, extra: Record<string, unknown> = {}) => ({
    document_id: "d1",
    version_id: "v1",
    filename: "Lease.pdf",
    file_type: "pdf",
    storage_path: "documents/u1/secret/path.pdf",
    library_kind: "project",
    start_char: 0,
    end_char: 5,
    excerpt_start_char: 0,
    excerpt,
    ...extra,
  });
  const searchWith = async (matches: unknown[], nextOffset: number | null = null) => {
    rpc.result = () => ({ data: { matches, next_offset: nextOffset, coverage: {} }, error: null });
    return JSON.parse(textOf(await withClient("alice", (c) => call(c, "search_documents", { query: "lease" }))));
  };

  it.each([
    [299, 299],
    [300, 300],
    [301, 300],
    [0, 0],
  ])("a %s-char excerpt becomes a %s-char snippet", async (length, expected) => {
    const body = await searchWith([row("s".repeat(length))]);
    expect(body.matches[0].snippet).toHaveLength(expected);
  });

  it("returns only id/title/project/kind/snippet, never storage paths or full text", async () => {
    const body = await searchWith([row("short", { text: "FULL DOCUMENT TEXT", content: "FULL" })]);
    expect(Object.keys(body.matches[0]).sort()).toEqual(
      ["document_id", "library_kind", "project_id", "snippet", "title"],
    );
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("FULL");
    expect(raw).not.toContain("storage_path");
    expect(raw).not.toContain("documents/u1/secret");
  });

  it("reports more results when the database has a next page", async () => {
    expect((await searchWith([row("a")], 10)).more).toBe(true);
    expect((await searchWith([row("a")], null)).more).toBe(false);
  });
});

// --- AC 3 / isolation: two users in parallel ----------------------------

describe("two users calling in parallel (multi-user mode)", () => {
  it("runs with PANDIAN_SINGLE_USER=0", () => {
    expect(process.env.PANDIAN_SINGLE_USER).toBe("0");
  });

  it("uses each caller's own keys for case_search, never the other's", async () => {
    const run = (user: string) =>
      withClient(user, async (c) => {
        const out: string[] = [];
        for (let i = 0; i < 3; i++) out.push(textOf(await call(c, "case_search", { query: `bail ${user}` })));
        return out;
      });
    const [alice, bob] = await Promise.all([run("alice"), run("bob")]);
    for (const text of alice) {
      expect(text).toContain("seen ik-alice-secret");
      expect(text).not.toContain("bob");
    }
    for (const text of bob) {
      expect(text).toContain("seen ik-bob-secret");
      expect(text).not.toContain("alice");
    }
    for (const [args] of lib.searchIndianKanoonCaseLaw.mock.calls as Array<[Record<string, unknown>]>) {
      const user = String(args.query).endsWith("alice") ? "alice" : "bob";
      expect(args).toMatchObject({ apiToken: KEYS[user]!.indiankanoon, firecrawlKey: KEYS[user]!.firecrawl });
    }
    expect(lib.searchIndianKanoonCaseLaw).toHaveBeenCalledTimes(6);
  });

  it("searches documents as each caller when requests interleave", async () => {
    rpc.result = (args) => ({
      data: {
        matches: [{ document_id: `doc-of-${String(args.p_user_id)}`, filename: "f", library_kind: "k", excerpt: "e" }],
        next_offset: null,
        coverage: {},
      },
      error: null,
    });
    const run = (user: string) =>
      Promise.all(
        [1, 2, 3].map(() =>
          request(app)
            .post("/mcp")
            .set({ ...HEADERS, "x-test-user": user })
            .send(toolCall(1, "search_documents", { query: "lease", user_id: user === "alice" ? "bob" : "alice" })),
        ),
      );
    const [alice, bob] = await Promise.all([run("alice"), run("bob")]);
    for (const res of alice) expect(res.body.result.content[0].text).toContain("doc-of-alice");
    for (const res of bob) expect(res.body.result.content[0].text).toContain("doc-of-bob");
    const users = rpc.calls.map((c) => c.args.p_user_id).sort();
    expect(users).toEqual(["alice", "alice", "alice", "bob", "bob", "bob"]);
  });

  it("does not leak a user's keys into any response", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...HEADERS, "x-test-user": "bob" })
      .send(toolCall(1, "case_search", { query: "bail" }));
    expect(JSON.stringify(res.body)).not.toContain("ik-alice-secret");
    expect(JSON.stringify(res.headers)).not.toMatch(/ik-(alice|bob)-secret|fc-(alice|bob)-secret/);
  });
});

// --- AC 1: the HTTP envelope --------------------------------------------

describe("raw JSON-RPC over POST", () => {
  it("answers a tools/call without an initialize handshake (stateless)", async () => {
    const res = await request(app).post("/mcp").set(HEADERS).send(toolCall(3, "case_search", { query: "bail" }));
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toMatchObject({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text" }] } });
    expect(res.headers["mcp-session-id"]).toBeUndefined();
  });

  it("answers a notification (no id) with 202 and an empty body, running nothing", async () => {
    const res = await request(app)
      .post("/mcp")
      .set(HEADERS)
      .send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(res.status).toBe(202);
    expect(res.text ?? "").toBe("");
  });

  it("does not run a tool sent as a notification (tools/call without id)", async () => {
    const res = await request(app)
      .post("/mcp")
      .set(HEADERS)
      .send({ jsonrpc: "2.0", method: "tools/call", params: { name: "case_search", arguments: { query: "bail" } } });
    expect(res.status).toBe(202);
    await sleep(20);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });

  it("rejects a batch of two requests: one message per HTTP request", async () => {
    const res = await request(app)
      .post("/mcp")
      .set(HEADERS)
      .send([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        toolCall(2, "map_statute_section", { act: "IPC", section: "302" }),
      ]);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      jsonrpc: "2.0",
      error: { code: -32600, message: "Batch requests are not supported." },
      id: null,
    });
  });

  it("runs nothing from a 100-message batch (no batch amplification)", async () => {
    const batch = Array.from({ length: 100 }, (_, i) => toolCall(i + 1, "case_search", { query: `q${i}` }));
    const res = await request(app).post("/mcp").set(HEADERS).send(batch);
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe(-32600);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });

  it("rejects a 101-message batch without running anything", async () => {
    const batch = Array.from({ length: 101 }, (_, i) => toolCall(i + 1, "case_search", { query: `q${i}` }));
    const res = await request(app).post("/mcp").set(HEADERS).send(batch);
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe(-32600);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });

  it("answers an empty batch with -32600 and runs nothing", async () => {
    const res = await request(app).post("/mcp").set(HEADERS).send([]);
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe(-32600);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty object", "{}"],
    ["a JSON string", '"hello"'],
    ["a number", "42"],
    ["null", "null"],
    ["an empty body", ""],
  ])("answers %s with a 400 JSON-RPC error and no stack", async (_label, body) => {
    const res = await request(app).post("/mcp").set(HEADERS).send(body);
    expect(res.status).toBe(400);
    expect(res.body.jsonrpc).toBe("2.0");
    expect([-32700, -32600]).toContain(res.body.error?.code);
    expect(JSON.stringify(res.body)).not.toMatch(STACK);
  });

  it("rejects a request that does not accept text/event-stream (406)", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...HEADERS, accept: "application/json" })
      .send({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(406);
    expect(JSON.stringify(res.body)).not.toMatch(STACK);
  });

  it("answers an unsupported JSON charset with a 415 JSON-RPC error and no stack", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await request(app)
      .post("/mcp")
      .set({ ...HEADERS, "content-type": "application/json; charset=latin1" })
      .send('{"jsonrpc":"2.0","id":1,"method":"ping"}');
    expect(res.status).toBe(415);
    expect(res.body.error?.code).toBe(-32600);
    expect(JSON.stringify(res.body ?? res.text)).not.toMatch(STACK);
    expect(JSON.stringify(res.body ?? res.text)).not.toContain("charset");
  });

  it("answers OPTIONS without a session (405 or a CORS no-op), never a tool run", async () => {
    const res = await request(app).options("/mcp").set({ "x-test-user": "alice" });
    expect([204, 405]).toContain(res.status);
  });

  it("serves /mcp with an 8 KB URL query string, ignoring it", async () => {
    const res = await request(app)
      .post(`/mcp?pad=${"a".repeat(8 * 1024)}`)
      .set(HEADERS)
      .send({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });
});

describe("request body size (1 MB limit)", () => {
  const LIMIT = 1024 * 1024;
  // A ping whose padding brings the serialized body to exactly `size` bytes.
  const pingOfSize = (size: number) => {
    const shell = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { _meta: { pad: "" } } });
    return shell.replace('"pad":""', `"pad":"${"p".repeat(size - shell.length)}"`);
  };

  it("accepts a body of exactly 1 MB", async () => {
    const body = pingOfSize(LIMIT);
    expect(Buffer.byteLength(body)).toBe(LIMIT);
    const res = await request(app).post("/mcp").set(HEADERS).send(body);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(1);
  });

  it("rejects a body one byte over 1 MB with 413 and a JSON-RPC error", async () => {
    const body = pingOfSize(LIMIT + 1);
    expect(Buffer.byteLength(body)).toBe(LIMIT + 1);
    const res = await request(app).post("/mcp").set(HEADERS).send(body);
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ jsonrpc: "2.0", error: { code: -32600, message: "Request too large." }, id: null });
  });

  it("counts bytes, not characters: 1 MB of Devanagari characters is over the limit", async () => {
    // Each Devanagari letter is 3 bytes in UTF-8.
    const shell = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { _meta: { pad: "" } } });
    const body = shell.replace('"pad":""', `"pad":"${"क".repeat(Math.ceil((LIMIT - shell.length) / 3) + 1)}"`);
    expect(body.length).toBeLessThan(LIMIT);
    const res = await request(app).post("/mcp").set(HEADERS).send(body);
    expect(res.status).toBe(413);
  });
});

// --- Cross-site request shapes (AC 5 + CSRF) ----------------------------

describe("cross-site requests", () => {
  const CROSS = { origin: "https://evil.example", "x-test-user": "alice" };

  it("gives a cross-site preflight no allow headers", async () => {
    const res = await request(app)
      .options("/mcp")
      .set({
        ...CROSS,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(res.headers["access-control-allow-headers"]).toBeUndefined();
    expect(res.headers["access-control-allow-methods"]).toBeUndefined();
  });

  it.each([
    ["text/plain", "text/plain"],
    ["text/plain with charset", "text/plain;charset=UTF-8"],
    ["text/plain with a json-looking parameter", "text/plain; x=application/json"],
    ["form-urlencoded", "application/x-www-form-urlencoded"],
    ["multipart", "multipart/form-data; boundary=x"],
  ])("does not run a tool from a %s simple request (415)", async (_label, contentType) => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...CROSS, accept: "application/json, text/event-stream", "content-type": contentType })
      .send(JSON.stringify(toolCall(1, "case_search", { query: "bail" })));
    expect(res.status).toBe(415);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  });

  it("does not run a document search from a text/plain simple request", async () => {
    const res = await request(app)
      .post("/mcp")
      .set({ ...CROSS, accept: "application/json, text/event-stream", "content-type": "text/plain" })
      .send(JSON.stringify(toolCall(1, "search_documents", { query: "lease" })));
    expect(res.status).toBe(415);
    expect(rpc.calls).toHaveLength(0);
  });
});
