import { describe, expect, it } from "vitest";
import { runToolCalls } from "../tools/toolDispatcher";
import {
  TOOLS,
  isDocumentMutatingTool,
  withoutDocumentMutatingTools,
} from "../tools/toolSchemas";
import { SUBAGENT_EXCLUDED_TOOL_NAMES } from "../tools/delegateTools";
import { INDIAN_LEGAL_CONTEXT } from "../prompts";

type ToolResult = { tool_call_id: string; content: string };

const runRaw = async (calls: { id: string; name: string; arguments: string }[]) => {
  const result = await runToolCalls(
    calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: c.arguments } })),
    new Map(),
    "user-1",
    {} as never,
    () => undefined,
  );
  return result.toolResults as ToolResult[];
};

const INDIA = ["map_statute_section", "compute_limitation"];
const names = (tools: unknown[]) =>
  tools.map((t) => (t as { function: { name: string } }).function.name);

describe("dispatcher: malformed arguments do not crash the turn", () => {
  it.each([
    ["invalid JSON", "{act: IPC"],
    ["empty string", ""],
    ["null", "null"],
    ["array", '["IPC","302"]'],
    ["number", "42"],
    ["string", '"IPC 302"'],
    ["wrong types", JSON.stringify({ act: 1, section: { n: 302 } })],
    ["empty fields", JSON.stringify({ act: "", section: "" })],
  ])("map_statute_section with %s returns one error result", async (_label, args) => {
    const results = await runRaw([{ id: "m1", name: "map_statute_section", arguments: args }]);
    expect(results).toHaveLength(1);
    expect(results[0].tool_call_id).toBe("m1");
    const r = JSON.parse(results[0].content);
    expect(r.error).toBe("Provide both act and section.");
    expect(results[0].content).not.toMatch(/\n\s+at\s/);
  });

  it.each([
    ["invalid JSON", "{"],
    ["empty string", ""],
    ["null", "null"],
    ["array", "[]"],
    ["wrong types", JSON.stringify({ article: {}, start_date: ["15/03/2022"] })],
    ["closed_days not an array", JSON.stringify({ article: "113", start_date: "15/03/2022", closed_days: "x" })],
  ])("compute_limitation with %s returns one error result", async (_label, args) => {
    const results = await runRaw([{ id: "l1", name: "compute_limitation", arguments: args }]);
    expect(results).toHaveLength(1);
    expect(results[0].tool_call_id).toBe("l1");
    expect(JSON.parse(results[0].content).error).toMatch(/Provide article and start_date/);
  });

  it("surfaces a LimitationError as a structured result through the dispatcher", async () => {
    const [res] = await runRaw([
      {
        id: "l2",
        name: "compute_limitation",
        arguments: JSON.stringify({ article: "999", start_date: "31/02/2025" }),
      },
    ]);
    const r = JSON.parse(res.content);
    expect(r.code).toBe("unknown_article");
    expect(Array.isArray(r.valid_articles)).toBe(true);
    expect(res.content).not.toContain("LimitationError");
  });

  it("answers several India tool calls in one batch, in order, each with its own id", async () => {
    const results = await runRaw([
      { id: "a", name: "map_statute_section", arguments: JSON.stringify({ act: "BNS", section: "103" }) },
      { id: "b", name: "compute_limitation", arguments: "not json" },
      {
        id: "c",
        name: "compute_limitation",
        arguments: JSON.stringify({ article: "116(b)", start_date: "2025-03-01", closed_days: ["31/03/2025"] }),
      },
      { id: "d", name: "map_statute_section", arguments: JSON.stringify({ act: "IPC", section: "99999" }) },
    ]);
    expect(results.map((r) => r.tool_call_id)).toEqual(["a", "b", "c", "d"]);
    expect(JSON.parse(results[0].content).found).toBe(true);
    expect(JSON.parse(results[1].content).error).toBeTruthy();
    expect(JSON.parse(results[2].content).lastDate).toBe("01/04/2025");
    expect(JSON.parse(results[3].content).found).toBe(false);
    for (const r of results) expect(typeof r.content).toBe("string");
  });
});

describe("India tools are present in every variant built from TOOLS", () => {
  it("appears exactly once each in TOOLS, with unique tool names overall", () => {
    const all = names(TOOLS);
    for (const n of INDIA) expect(all.filter((x) => x === n)).toHaveLength(1);
    expect(new Set(all).size).toBe(all.length);
  });

  it("survives the no-ask_inputs variant", () => {
    const v = TOOLS.filter((tool) => tool.function.name !== "ask_inputs");
    for (const n of INDIA) expect(names(v)).toContain(n);
  });

  it("survives the read-only (no document mutation) variant", () => {
    for (const n of INDIA) expect(isDocumentMutatingTool(n)).toBe(false);
    for (const n of INDIA) expect(names(withoutDocumentMutatingTools([...TOOLS]))).toContain(n);
  });

  it("is not excluded from subagents", () => {
    for (const n of INDIA) expect(SUBAGENT_EXCLUDED_TOOL_NAMES.has(n)).toBe(false);
  });

  it("is named in the Indian legal context prompt", () => {
    for (const n of INDIA) expect(INDIAN_LEGAL_CONTEXT).toContain(n);
  });
});
