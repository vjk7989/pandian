import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lib = vi.hoisted(() => ({
  searchIndianKanoonCaseLaw: vi.fn(),
  verifyIndianKanoonCitations: vi.fn(),
}));
vi.mock("../../../lib/indiankanoon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/indiankanoon")>()),
  searchIndianKanoonCaseLaw: lib.searchIndianKanoonCaseLaw,
  verifyIndianKanoonCitations: lib.verifyIndianKanoonCitations,
}));
const chat = vi.hoisted(() => ({ comparePassage: vi.fn() }));
vi.mock("../../chat/chat.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/chat.service")>()),
  comparePassage: chat.comparePassage,
}));

import { IndianKanoonError } from "../../../lib/indiankanoon";
import { createMcpServer } from "../mcpServer.service";

const TOKEN = "ik-secret-token-123";
const loadKeys = vi.fn(async () => ({ indiankanoon: TOKEN, firecrawl: "fc-secret-key" }));

let client: Client;
let close: () => Promise<void>;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = createMcpServer({ loadKeys });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => {
    await client.close();
    await server.close();
  };
});
afterEach(async () => {
  await close();
  vi.restoreAllMocks();
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

describe("tool listing", () => {
  it("lists the five tools with input schemas", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "case_search",
      "compare_passage",
      "compute_limitation",
      "lookup_citation",
      "map_statute_section",
    ]);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema]));
    expect(byName.case_search!.required).toEqual(["query"]);
    expect(Object.keys(byName.case_search!.properties!)).toEqual([
      "query",
      "court",
      "filedAfter",
      "filedBefore",
    ]);
    expect(byName.lookup_citation!.required).toEqual(["citations"]);
    expect(byName.compare_passage!.required).toEqual(["passage"]);
    expect(byName.map_statute_section!.required).toEqual(["act", "section"]);
    expect(byName.compute_limitation!.required).toEqual(["article", "start_date"]);
  });
});

describe("case tools", () => {
  it("case_search passes its input and the keys to the search, and returns JSON text", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [{ title: "A v B" }] });

    const result = await call("case_search", {
      query: "anticipatory bail",
      court: "delhi",
      filedAfter: "01/01/2020",
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result))).toEqual({ results: [{ title: "A v B" }] });
    expect(lib.searchIndianKanoonCaseLaw).toHaveBeenCalledWith({
      query: "anticipatory bail",
      court: "delhi",
      filedAfter: "01/01/2020",
      apiToken: TOKEN,
      firecrawlKey: "fc-secret-key",
    });
  });

  it("lookup_citation verifies the citations", async () => {
    lib.verifyIndianKanoonCitations.mockResolvedValue({ results: [{ status: "ok" }] });
    const result = await call("lookup_citation", { citations: ["(2020) 1 SCC 1"] });
    expect(JSON.parse(textOf(result))).toEqual({ results: [{ status: "ok" }] });
    expect(lib.verifyIndianKanoonCitations).toHaveBeenCalledWith({
      citations: ["(2020) 1 SCC 1"],
      apiToken: TOKEN,
      firecrawlKey: "fc-secret-key",
    });
  });

  it("compare_passage maps case_id and returns the comparison", async () => {
    chat.comparePassage.mockResolvedValue({ result: { found: "exact" } });
    const result = await call("compare_passage", { case_id: 42, passage: "the quoted text" });
    expect(JSON.parse(textOf(result))).toEqual({ found: "exact" });
    expect(chat.comparePassage).toHaveBeenCalledWith({
      citation: undefined,
      caseId: 42,
      passage: "the quoted text",
      apiToken: TOKEN,
      firecrawlKey: "fc-secret-key",
    });
  });

  it("returns the library's own error text, as a tool error, when no token is connected", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({
      error: "Add an Indian Kanoon API token in Settings → Connectors to use this Indian Kanoon tool.",
    });
    const result = await call("case_search", { query: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Indian Kanoon API token");
  });

  it("turns a typed upstream error into its fixed message", async () => {
    lib.searchIndianKanoonCaseLaw.mockRejectedValue(new IndianKanoonError("rate_limit"));
    const result = await call("case_search", { query: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Indian Kanoon rate limit exceeded. Try again in a little while.");
  });

  it("hides an unexpected failure behind fixed text, with no token in the output or logs", async () => {
    lib.searchIndianKanoonCaseLaw.mockRejectedValue(
      new Error(`upstream said Authorization: Token ${TOKEN} for /home/me`),
    );
    const result = await call("case_search", { query: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
    expect(textOf(result)).not.toContain(TOKEN);
    expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(TOKEN);
  });
});

describe("statute and limitation tools", () => {
  it("map_statute_section maps IPC 302 to BNS 103", async () => {
    const result = await call("map_statute_section", { act: "IPC", section: "302" });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(textOf(result));
    expect(body.found).toBe(true);
    expect(JSON.stringify(body.matches)).toContain("103");
    expect(loadKeys).not.toHaveBeenCalled();
  });

  it("compute_limitation returns a last date and needs no credentials", async () => {
    const result = await call("compute_limitation", { article: "113", start_date: "01/01/2024" });
    expect(result.isError).toBeFalsy();
    expect(typeof JSON.parse(textOf(result))).toBe("object");
    expect(loadKeys).not.toHaveBeenCalled();
  });

  it("compute_limitation reports an unknown article as a structured tool error", async () => {
    const result = await call("compute_limitation", { article: "99999", start_date: "01/01/2024" });
    expect(result.isError).toBe(true);
    const body = JSON.parse(textOf(result));
    expect(body.code).toBe("unknown_article");
    expect(body.error).toEqual(expect.any(String));
    expect(body.valid_articles.length).toBeGreaterThan(0);
  });

  it("accepts a real leap-day filing date", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [] });
    const result = await call("case_search", { query: "x", filedAfter: "29/02/2024" });
    expect(result.isError).toBeFalsy();
  });
});

describe("input validation", () => {
  it.each([
    ["case_search", { query: "" }],
    ["case_search", { query: "x", court: "mars" }],
    ["case_search", { query: "x", filedAfter: "2020-01-01" }],
    ["case_search", { query: "x", filedAfter: "31/02/2024" }],
    ["case_search", { query: "x", filedBefore: "00/01/2024" }],
    ["case_search", { query: "x", filedBefore: "29/02/2023" }],
    ["lookup_citation", { citations: [] }],
    ["lookup_citation", { citations: Array.from({ length: 51 }, () => "c") }],
    ["compare_passage", { passage: "" }],
    ["map_statute_section", { act: "IPC" }],
    ["compute_limitation", { article: "113" }],
  ])("rejects %s %j as a tool error without calling a library", async (name, args) => {
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
    expect(lib.verifyIndianKanoonCitations).not.toHaveBeenCalled();
    expect(chat.comparePassage).not.toHaveBeenCalled();
  });
});
