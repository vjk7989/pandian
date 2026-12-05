import { expect, it } from "vitest";
import { runToolCalls } from "../tools/toolDispatcher";
import { TOOLS } from "../tools/toolSchemas";

const call = async (name: string, args: unknown) => {
  const result = await runToolCalls(
    [{ id: "c1", function: { name, arguments: JSON.stringify(args) } }],
    new Map(),
    "user-1",
    {} as never,
    () => undefined,
  );
  return (result.toolResults as { tool_call_id: string; content: string }[])[0];
};

it("advertises both India tools in the always-on schema list", () => {
  const names = TOOLS.map((t) => t.function.name);
  expect(names).toContain("map_statute_section");
  expect(names).toContain("compute_limitation");
});

it("routes map_statute_section and compute_limitation", async () => {
  const m = await call("map_statute_section", { act: "IPC", section: "302" });
  expect(m.tool_call_id).toBe("c1");
  expect(JSON.parse(m.content).matches[0].to).toEqual({ act: "BNS", section: "103(1)" });
  const l = await call("compute_limitation", {
    article: "113",
    start_date: "15/03/2022",
  });
  expect(JSON.parse(l.content).lastDate).toBe("15/03/2025");
});
