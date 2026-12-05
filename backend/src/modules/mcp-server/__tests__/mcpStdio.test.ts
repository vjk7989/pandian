// The stdio entry point speaks MCP on stdout and nothing else. This starts the
// real entry (via tsx) with a bare environment, does the MCP handshake over
// stdin, and checks that every byte on stdout is a JSON-RPC message.
import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const BACKEND = path.resolve(__dirname, "../../../..");

describe("src/mcpStdio.ts", () => {
  it("writes only protocol messages to stdout and lists the five tools", async () => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/mcpStdio.ts"],
      {
        cwd: BACKEND,
        // No database and no keys: startup must not need either.
        env: {
          PATH: process.env.PATH ?? "",
          Path: process.env.Path ?? "",
          SystemRoot: process.env.SystemRoot ?? "",
          TEMP: process.env.TEMP ?? "",
          TMP: process.env.TMP ?? "",
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));

    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });

    const deadline = Date.now() + 90_000;
    while (!/"id":2/.test(stdout) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    child.kill();

    const lines = stdout.split("\n").filter((line) => line.trim());
    expect(lines.length, `stderr: ${stderr.slice(0, 500)}`).toBeGreaterThanOrEqual(2);
    const messages = lines.map((line) => JSON.parse(line) as { jsonrpc: string; id?: number });
    for (const message of messages) expect(message.jsonrpc).toBe("2.0");
    const list = messages.find((m) => m.id === 2) as unknown as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((t) => t.name).sort()).toEqual([
      "case_search",
      "compare_passage",
      "compute_limitation",
      "lookup_citation",
      "map_statute_section",
    ]);
  }, 120_000);
});
