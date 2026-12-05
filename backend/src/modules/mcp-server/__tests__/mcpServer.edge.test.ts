// Edge cases for the MCP server module (ADR-4b): protocol behaviour, input
// validation at both sides of every limit, concurrency, and the case tools'
// fixed texts with no Indian Kanoon token. The libraries run for real unless a
// test replaces them; the network is stubbed so nothing leaves the process.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  LATEST_PROTOCOL_VERSION,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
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

import {
  INDIANKANOON_TOKEN_REQUIRED_MESSAGE,
  IndianKanoonError,
} from "../../../lib/indiankanoon";
import { comparePassage as realComparePassage } from "../../chat/engine/tools/indianKanoonDocumentTools";
import { createMcpServer, type McpServerKeys } from "../mcpServer.service";

const TOKEN = "ik-edge-secret-token-987";
const FIRECRAWL = "fc-edge-secret-key-654";
let keys: McpServerKeys = { indiankanoon: TOKEN, firecrawl: FIRECRAWL };
const loadKeys = vi.fn(async () => keys);

let client: Client;
let close: () => Promise<void>;

beforeEach(async () => {
  vi.clearAllMocks();
  keys = { indiankanoon: TOKEN, firecrawl: FIRECRAWL };
  // No test may reach Indian Kanoon or Firecrawl.
  vi.stubEnv("FIRECRAWL_BASE_URL", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("network is not allowed in this test");
    }),
  );
  // Default to the real implementations; tests that need a stub override.
  const actual = await vi.importActual<typeof import("../../../lib/indiankanoon")>(
    "../../../lib/indiankanoon",
  );
  lib.searchIndianKanoonCaseLaw.mockImplementation(actual.searchIndianKanoonCaseLaw);
  lib.verifyIndianKanoonCitations.mockImplementation(actual.verifyIndianKanoonCitations);
  chat.comparePassage.mockImplementation(realComparePassage);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  const server = createMcpServer({ loadKeys });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "edge", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => {
    await client.close();
    await server.close();
  };
});
afterEach(async () => {
  await close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
const noLibraryCalled = () => {
  expect(lib.searchIndianKanoonCaseLaw).not.toHaveBeenCalled();
  expect(lib.verifyIndianKanoonCitations).not.toHaveBeenCalled();
  expect(chat.comparePassage).not.toHaveBeenCalled();
};

/** A raw JSON-RPC peer, for requests the SDK client would not send. */
async function rawPeer() {
  const server = createMcpServer({ loadKeys });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const received: JSONRPCMessage[] = [];
  clientSide.onmessage = (m) => received.push(m);
  await server.connect(serverSide);
  await clientSide.start();
  const reply = async (id: number) => {
    for (let i = 0; i < 100; i++) {
      const hit = received.find((m) => "id" in m && m.id === id);
      if (hit) return hit as JSONRPCMessage & { result?: Record<string, unknown>; error?: unknown };
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no reply to ${id}`);
  };
  const init = (id: number, protocolVersion: string) =>
    clientSide.send({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "raw", version: "1" } },
    });
  return {
    send: (m: JSONRPCMessage) => clientSide.send(m),
    init,
    reply,
    received,
    close: async () => {
      await clientSide.close();
      await server.close();
    },
  };
}

describe("protocol (AC 1, 4)", () => {
  it("negotiates an older supported protocol version as requested", async () => {
    const peer = await rawPeer();
    await peer.init(1, "2024-11-05");
    expect((await peer.reply(1)).result?.protocolVersion).toBe("2024-11-05");
    await peer.close();
  });

  it("answers an unknown newer protocol version with the latest it supports", async () => {
    const peer = await rawPeer();
    await peer.init(1, "2099-01-01");
    expect((await peer.reply(1)).result?.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    await peer.close();
  });

  it("survives a second initialize and keeps serving tools", async () => {
    const peer = await rawPeer();
    await peer.init(1, "2025-03-26");
    await peer.reply(1);
    await peer.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await peer.init(2, "2025-03-26");
    const second = await peer.reply(2);
    expect(second.result ?? second.error).toBeDefined();
    await peer.send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "map_statute_section", arguments: { act: "IPC", section: "302" } },
    });
    const result = (await peer.reply(3)).result as unknown as ToolResult;
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result)).found).toBe(true);
    await peer.close();
  });

  it("ignores unknown notifications and answers an unknown method with a JSON-RPC error", async () => {
    const peer = await rawPeer();
    await peer.init(1, "2025-03-26");
    await peer.reply(1);
    await peer.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await peer.send({ jsonrpc: "2.0", method: "notifications/whatever", params: { x: 1 } });
    await peer.send({ jsonrpc: "2.0", id: 2, method: "no/such/method" });
    const reply = await peer.reply(2);
    expect(reply.error).toMatchObject({ code: -32601 });
    // A notification is never answered.
    expect(peer.received.filter((m) => !("id" in m) || m.id === undefined)).toEqual([]);
    await peer.close();
  });

  it("returns a tool error, not a protocol error, for an unknown tool name", async () => {
    const result = await call("drop_tables", { x: 1 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Tool drop_tables not found");
    noLibraryCalled();
  });

  it("returns a tool error when arguments are missing altogether", async () => {
    const result = (await client.callTool({ name: "map_statute_section" })) as unknown as ToolResult;
    expect(result.isError).toBe(true);
  });
});

describe("tool inputs (AC 1, 4)", () => {
  it("strips extra properties, so a caller cannot supply its own token or limit", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [] });
    const result = await call("case_search", {
      query: "bail",
      apiToken: "attacker-token",
      firecrawlKey: "attacker-key",
      limit: 9999,
    });
    expect(result.isError).toBeFalsy();
    expect(lib.searchIndianKanoonCaseLaw).toHaveBeenCalledWith({
      query: "bail",
      apiToken: TOKEN,
      firecrawlKey: FIRECRAWL,
    });
  });

  it.each([
    ["case_search", { query: 42 }],
    ["case_search", { query: null }],
    ["case_search", { query: ["bail"] }],
    ["case_search", { query: "   " }],
    ["case_search", { query: "x".repeat(501) }],
    ["case_search", { query: "x", court: "Delhi" }],
    ["case_search", { query: "x", court: "" }],
    ["case_search", { query: "x", filedAfter: "1/1/2024" }],
    ["case_search", { query: "x", filedBefore: "2024-01-01" }],
    ["case_search", { query: "x", filedAfter: " 01/01/2024" }],
    ["lookup_citation", { citations: "(2020) 1 SCC 1" }],
    ["lookup_citation", { citations: [1, 2] }],
    ["lookup_citation", { citations: ["   "] }],
    ["lookup_citation", { citations: ["c".repeat(301)] }],
    ["lookup_citation", { citations: Array.from({ length: 51 }, (_, i) => `(2020) ${i} SCC 1`) }],
    ["compare_passage", { case_id: 0, passage: "p" }],
    ["compare_passage", { case_id: -3, passage: "p" }],
    ["compare_passage", { case_id: 1.5, passage: "p" }],
    ["compare_passage", { case_id: "42", passage: "p" }],
    ["compare_passage", { citation: "", passage: "p" }],
    ["compare_passage", { case_id: 42, passage: "p".repeat(5001) }],
    ["compare_passage", { case_id: 42 }],
    ["map_statute_section", { act: 302, section: "302" }],
    ["map_statute_section", { act: "IPC", section: "" }],
    ["map_statute_section", { act: "I".repeat(101), section: "302" }],
    ["compute_limitation", { article: "113", start_date: 20240101 }],
    ["compute_limitation", { article: "", start_date: "01/01/2024" }],
    ["compute_limitation", { article: "113", start_date: "01/01/2024", closed_days: "01/01/2024" }],
    [
      "compute_limitation",
      { article: "113", start_date: "01/01/2024", closed_days: Array.from({ length: 367 }, () => "01/01/2024") },
    ],
    ["compute_limitation", { article: "113", start_date: "01/01/2024", closed_days: ["x".repeat(21)] }],
  ])("rejects %s %j as a tool error without calling a library", async (name, args) => {
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/);
    noLibraryCalled();
  });

  it("accepts exactly 50 citations (the cap) and empty-string-free arrays", async () => {
    lib.verifyIndianKanoonCitations.mockResolvedValue({ results: [] });
    const citations = Array.from({ length: 50 }, (_, i) => `(2020) ${i + 1} SCC 1`);
    const result = await call("lookup_citation", { citations });
    expect(result.isError).toBeFalsy();
    expect(lib.verifyIndianKanoonCitations.mock.calls[0]![0].citations).toHaveLength(50);
  });

  it("accepts a query and passage exactly at their length limits", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [] });
    chat.comparePassage.mockResolvedValue({ result: { found: "not_found" } });
    expect((await call("case_search", { query: "q".repeat(500) })).isError).toBeFalsy();
    expect((await call("compare_passage", { case_id: 1, passage: "p".repeat(5000) })).isError).toBeFalsy();
    expect(
      (await call("lookup_citation", { citations: ["c".repeat(300)] })).isError,
    ).toBeFalsy();
  });

  it("trims a query before passing it on", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [] });
    await call("case_search", { query: "  bail  " });
    expect(lib.searchIndianKanoonCaseLaw.mock.calls[0]![0].query).toBe("bail");
  });

  it("passes a Devanagari query through unchanged and returns Unicode JSON intact", async () => {
    const query = "अग्रिम जमानत धारा 438";
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ query, results: [{ caseName: "राज्य बनाम मोहन" }] });
    const result = await call("case_search", { query, court: "allahabad" });
    expect(result.isError).toBeFalsy();
    expect(lib.searchIndianKanoonCaseLaw.mock.calls[0]![0].query).toBe(query);
    expect(JSON.parse(textOf(result))).toEqual({ query, results: [{ caseName: "राज्य बनाम मोहन" }] });
  });

  it("maps a Devanagari act name to the fixed not-found answer, not a crash", async () => {
    const result = await call("map_statute_section", { act: "भारतीय दंड संहिता", section: "302" });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result)).found).toBe(false);
  });

  it("maps BNS 103 back to IPC 302", async () => {
    const result = await call("map_statute_section", { act: "BNS", section: "103" });
    expect(JSON.stringify(JSON.parse(textOf(result)).matches)).toContain('"302"');
  });

  it.each(["31/02/2024", "29/02/2023", "00/01/2024", "01/13/2024"])(
    "compute_limitation reports the impossible date %s as a tool error",
    async (start_date) => {
      const result = await call("compute_limitation", { article: "113", start_date });
      expect(result.isError).toBe(true);
      // The structured error goes whole, so a caller can see the code too.
      expect(JSON.parse(textOf(result))).toMatchObject({
        error: `Not a real calendar date: ${start_date}`,
        code: expect.any(String),
      });
    },
  );

  it("compute_limitation accepts a leap day and an ISO date", async () => {
    const leap = await call("compute_limitation", { article: "113", start_date: "29/02/2024" });
    expect(leap.isError).toBeFalsy();
    expect(JSON.parse(textOf(leap)).lastDate).toBe("28/02/2027");
    const iso = await call("compute_limitation", { article: "113", start_date: "2024-01-01" });
    expect(iso.isError).toBeFalsy();
  });

  it("compute_limitation reports an unreadable closed day as a tool error", async () => {
    const result = await call("compute_limitation", {
      article: "113",
      start_date: "01/01/2024",
      closed_days: ["garbage"],
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result))).toMatchObject({
      error: "Unrecognised date: garbage",
      code: expect.any(String),
    });
  });

  it("compute_limitation accepts an empty closed_days array", async () => {
    const result = await call("compute_limitation", {
      article: "113",
      start_date: "01/01/2024",
      closed_days: [],
    });
    expect(result.isError).toBeFalsy();
  });

  it("compare_passage with both citation and case_id passes both; the case id wins", async () => {
    chat.comparePassage.mockResolvedValue({ result: { found: "exact" } });
    await call("compare_passage", { citation: "(2020) 1 SCC 1", case_id: 7, passage: "text" });
    expect(chat.comparePassage).toHaveBeenCalledWith(
      expect.objectContaining({ citation: "(2020) 1 SCC 1", caseId: 7 }),
    );
  });

  it("compare_passage with neither citation nor case_id is a tool error with fixed text", async () => {
    const result = await call("compare_passage", { passage: "text" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Provide a citation or a case_id.");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("concurrency", () => {
  it("answers several calls in flight at once, each with its own result", async () => {
    // Resolve in the reverse order of the calls.
    lib.searchIndianKanoonCaseLaw.mockImplementation(
      async ({ query }: { query: string }) => {
        await new Promise((r) => setTimeout(r, query === "first" ? 60 : 5));
        return { query };
      },
    );
    lib.verifyIndianKanoonCitations.mockImplementation(async ({ citations }: { citations: string[] }) => {
      await new Promise((r) => setTimeout(r, 30));
      return { citations };
    });
    const [first, second, cite, map, limitation] = await Promise.all([
      call("case_search", { query: "first" }),
      call("case_search", { query: "second" }),
      call("lookup_citation", { citations: ["(2019) 2 SCC 3"] }),
      call("map_statute_section", { act: "IPC", section: "302" }),
      call("compute_limitation", { article: "113", start_date: "01/01/2024" }),
    ]);
    expect(JSON.parse(textOf(first)).query).toBe("first");
    expect(JSON.parse(textOf(second)).query).toBe("second");
    expect(JSON.parse(textOf(cite)).citations).toEqual(["(2019) 2 SCC 3"]);
    expect(JSON.parse(textOf(map)).found).toBe(true);
    expect(JSON.parse(textOf(limitation)).lastDate).toBe("01/01/2027");
    expect(loadKeys).toHaveBeenCalledTimes(3);
  });

  it("keeps the raw JSON-RPC ids matched when replies finish out of order", async () => {
    lib.searchIndianKanoonCaseLaw.mockImplementation(async ({ query }: { query: string }) => {
      await new Promise((r) => setTimeout(r, Number(query)));
      return { query };
    });
    const peer = await rawPeer();
    await peer.init(1, "2025-03-26");
    await peer.reply(1);
    await peer.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const delays = [50, 10, 30, 1];
    await Promise.all(
      delays.map((ms, i) =>
        peer.send({
          jsonrpc: "2.0",
          id: 100 + i,
          method: "tools/call",
          params: { name: "case_search", arguments: { query: String(ms) } },
        }),
      ),
    );
    for (const [i, ms] of delays.entries()) {
      const result = (await peer.reply(100 + i)).result as unknown as ToolResult;
      expect(JSON.parse(textOf(result)).query).toBe(String(ms));
    }
    await peer.close();
  });
});

describe("credentials and errors (AC 3, 4)", () => {
  it.each([
    ["case_search", { query: "bail" }],
    ["lookup_citation", { citations: ["(2020) 1 SCC 1"] }],
    ["compare_passage", { citation: "(2020) 1 SCC 1", passage: "text" }],
    ["compare_passage", { case_id: 42, passage: "text" }],
  ])("with no token or Firecrawl key, %s %j returns the fixed connect text", async (name, args) => {
    keys = { indiankanoon: null, firecrawl: null };
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(INDIANKANOON_TOKEN_REQUIRED_MESSAGE);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only token as no token", async () => {
    keys = { indiankanoon: "   ", firecrawl: "  " };
    const result = await call("case_search", { query: "bail" });
    expect(textOf(result)).toBe(INDIANKANOON_TOKEN_REQUIRED_MESSAGE);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("statute and limitation tools still work with no keys, and never load them", async () => {
    keys = {};
    expect((await call("map_statute_section", { act: "CrPC", section: "438" })).isError).toBeFalsy();
    expect(
      (await call("compute_limitation", { article: "113", start_date: "01/01/2024" })).isError,
    ).toBeFalsy();
    expect(loadKeys).not.toHaveBeenCalled();
  });

  it("loads the keys on every case call, so a token saved after start is used", async () => {
    keys = { indiankanoon: null, firecrawl: null };
    expect(textOf(await call("case_search", { query: "bail" }))).toBe(INDIANKANOON_TOKEN_REQUIRED_MESSAGE);
    keys = { indiankanoon: "saved-later", firecrawl: null };
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ results: [] });
    expect((await call("case_search", { query: "bail" })).isError).toBeFalsy();
    expect(lib.searchIndianKanoonCaseLaw).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiToken: "saved-later" }),
    );
    expect(loadKeys).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["credentials", "Indian Kanoon rejected the configured API token. Check it in Settings → Connectors."],
    ["unavailable", "Indian Kanoon is unavailable right now. Try again later."],
    ["bad_request", "Indian Kanoon could not process that request. Try rephrasing the query."],
    ["not_connected", INDIANKANOON_TOKEN_REQUIRED_MESSAGE],
  ] as const)("maps the typed %s error from every case tool to its fixed text", async (kind, text) => {
    lib.verifyIndianKanoonCitations.mockRejectedValue(new IndianKanoonError(kind));
    chat.comparePassage.mockRejectedValue(new IndianKanoonError(kind));
    const cite = await call("lookup_citation", { citations: ["(2020) 1 SCC 1"] });
    const compare = await call("compare_passage", { case_id: 1, passage: "p" });
    for (const r of [cite, compare]) {
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(text);
    }
  });

  it("hides a failure to load the keys behind fixed text", async () => {
    loadKeys.mockRejectedValueOnce(new Error(`db said password=${TOKEN} at /srv/stack.ts:1`));
    const result = await call("lookup_citation", { citations: ["(2020) 1 SCC 1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
    expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(TOKEN);
  });

  it.each([
    ["a TypeError", () => new TypeError(`Cannot read properties of undefined (token ${TOKEN})`)],
    ["a thrown string", () => `raw upstream body ${TOKEN}`],
    ["a thrown object", () => ({ message: TOKEN, stack: "at secret.ts:1" })],
    ["undefined", () => undefined],
  ])("hides %s from compare_passage behind fixed text", async (_label, make) => {
    chat.comparePassage.mockImplementation(async () => {
      throw make();
    });
    const result = await call("compare_passage", { case_id: 1, passage: "p" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool failed. Try again.");
    const logged = JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("secret.ts");
  });

  it("a library result with a non-string error field is returned as data, not an error", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue({ error: { nested: true }, results: [] });
    const result = await call("case_search", { query: "x" });
    expect(result.isError).toBeFalsy();
  });

  it("a null library result is returned as JSON null, not a crash", async () => {
    lib.searchIndianKanoonCaseLaw.mockResolvedValue(null);
    const result = await call("case_search", { query: "x" });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe("null");
  });
});
