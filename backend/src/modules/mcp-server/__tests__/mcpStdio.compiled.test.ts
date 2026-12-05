// The COMPILED stdio entry (dist/mcpStdio.js, what `npm run mcp:stdio` and a
// coding CLI start) driven as a real client would drive it (AC 1-4). Run
// `npm run build` first; without a current dist/mcpStdio.js these tests are skipped.
//
// The process runs from an empty directory (so no backend/.env is read) with a
// bare environment. No test reaches Indian Kanoon or Firecrawl: case tools run
// with no token, and the database URL points at a closed local port.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BACKEND = path.resolve(__dirname, "../../../..");
const ENTRY = path.join(BACKEND, "dist", "mcpStdio.js");
// CI runs the tests before it builds, and a developer's dist may be older than
// the source: run only against a build at least as new as what it was built from.
const newestSource = (): number => {
  const dir = path.join(BACKEND, "src", "modules", "mcp-server");
  const files = [
    path.join(BACKEND, "src", "mcpStdio.ts"),
    ...readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => path.join(dir, f)),
  ];
  return Math.max(...files.map((f) => statSync(f).mtimeMs));
};
const BUILT = existsSync(ENTRY) && statSync(ENTRY).mtimeMs >= newestSource();
const FIXED_CONNECT_TEXT =
  "Add an Indian Kanoon API token in Settings → Connectors to use this Indian Kanoon tool.";
const ENV_TOKEN = "ik-compiled-env-token-31337";
const DB_SECRET = "sb-compiled-secret-key-4242";

const baseEnv = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
};

type Rpc = { jsonrpc: string; id?: number; result?: Record<string, unknown>; error?: { code: number } };
type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let cwd: string;
beforeAll(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "pandian-mcp-"));
});
afterAll(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe.skipIf(!BUILT)("dist/mcpStdio.js with the SDK stdio client", () => {
  it("initializes, lists five tools, maps IPC 302 to BNS 103, and answers case tools with fixed text", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [ENTRY],
      cwd,
      // A database that refuses connections: keys fall back to the (empty) environment.
      env: { ...baseEnv(), SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: DB_SECRET },
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const client = new Client({ name: "compiled-test", version: "1" });
    // A non-JSON line on stdout surfaces here as a parse error.
    const transportErrors: unknown[] = [];
    client.onerror = (error) => transportErrors.push(error);

    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe("pandian-india-legal");

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "case_search",
        "compare_passage",
        "compute_limitation",
        "lookup_citation",
        "map_statute_section",
      ]);

      const mapped = (await client.callTool({
        name: "map_statute_section",
        arguments: { act: "IPC", section: "302" },
      })) as unknown as ToolResult;
      expect(mapped.isError).toBeFalsy();
      const body = JSON.parse(textOf(mapped)) as {
        found: boolean;
        matches: Array<{ from: { act: string; section: string }; to: { act: string; section: string } }>;
      };
      expect(body.found).toBe(true);
      expect(body.matches[0]!.from).toEqual({ act: "IPC", section: "302" });
      expect(body.matches[0]!.to.act).toBe("BNS");
      expect(body.matches[0]!.to.section).toMatch(/^103/);

      const search = (await client.callTool({
        name: "case_search",
        arguments: { query: "अग्रिम जमानत" },
      })) as unknown as ToolResult;
      expect(search.isError).toBe(true);
      expect(textOf(search)).toBe(FIXED_CONNECT_TEXT);

      const bad = (await client.callTool({
        name: "lookup_citation",
        arguments: { citations: [] },
      })) as unknown as ToolResult;
      expect(bad.isError).toBe(true);

      expect(transportErrors).toEqual([]);
      expect(stderr).not.toContain(DB_SECRET);
      expect(stderr).toContain("Pandian MCP server ready on stdio");

      // SIGTERM ends the process (on Windows, kill() terminates it outright).
      const closed = new Promise<void>((resolve) => (transport.onclose = () => resolve()));
      process.kill(transport.pid!, "SIGTERM");
      await closed;
    } finally {
      await client.close().catch(() => {});
    }
  }, 90_000);
});

describe.skipIf(!BUILT)("dist/mcpStdio.js on raw stdin", () => {
  let child: ChildProcessWithoutNullStreams;
  let stdout = "";
  let stderr = "";
  let exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const messages = () =>
    stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as Rpc);
  const reply = async (id: number): Promise<Rpc> => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const hit = stdout.includes(`"id":${id}`) ? messages().find((m) => m.id === id) : undefined;
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no reply to ${id}; stderr: ${stderr.slice(0, 500)}`);
  };
  const init = (id: number, protocolVersion: string) =>
    send({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "raw", version: "1" } },
    });
  const callTool = (id: number, name: string, args: Record<string, unknown>) =>
    send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  beforeAll(() => {
    child = spawn(process.execPath, [ENTRY], {
      cwd,
      // An env token is present but only credential-free tools are called.
      env: { ...baseEnv(), INDIANKANOON_API_TOKEN: ENV_TOKEN },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    exit = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  });
  afterAll(() => {
    if (child.exitCode === null) child.kill();
  });

  it("answers an older protocol version with that version", async () => {
    init(1, "2024-11-05");
    expect((await reply(1)).result?.protocolVersion).toBe("2024-11-05");
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }, 60_000);

  it("survives a malformed line and a non-JSON-RPC object, writing nothing for them", async () => {
    child.stdin.write("this is not json\n");
    child.stdin.write("{\"jsonrpc\":\"2.0\",\"id\":\n");
    child.stdin.write("{\"hello\":\"world\"}\n");
    child.stdin.write("\r\n");
    callTool(2, "map_statute_section", { act: "IPC", section: "302" });
    const result = (await reply(2)).result as unknown as ToolResult;
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result)).found).toBe(true);
    expect(child.exitCode).toBeNull();
  });

  it("answers a second initialize (newer version gets the latest) and keeps serving", async () => {
    init(3, "2099-12-31");
    const second = await reply(3);
    expect(second.result?.protocolVersion ?? second.error).toBeDefined();
    if (second.result) expect(second.result.protocolVersion).not.toBe("2099-12-31");
    callTool(4, "compute_limitation", { article: "113", start_date: "01/01/2024" });
    expect(((await reply(4)).result as unknown as ToolResult).isError).toBeFalsy();
  });

  it("returns a tool error for an unknown tool and a JSON-RPC error for an unknown method", async () => {
    callTool(5, "rm_rf", {});
    const unknownTool = (await reply(5)).result as unknown as ToolResult;
    expect(unknownTool.isError).toBe(true);
    send({ jsonrpc: "2.0", id: 6, method: "nope/nope" });
    expect((await reply(6)).error?.code).toBe(-32601);
    send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } });
  });

  it("returns invalid input as a tool error", async () => {
    callTool(7, "compute_limitation", { article: "113", start_date: 20240101 });
    const result = (await reply(7)).result as unknown as ToolResult;
    expect(result.isError).toBe(true);
  });

  it("answers concurrent calls with matched ids", async () => {
    const sections = ["302", "304B", "420", "498A", "376"];
    sections.forEach((section, i) => callTool(10 + i, "map_statute_section", { act: "IPC", section }));
    for (const [i, section] of sections.entries()) {
      const result = (await reply(10 + i)).result as unknown as ToolResult;
      const body = JSON.parse(textOf(result)) as { matches?: Array<{ from: { section: string } }> };
      if (body.matches) expect(body.matches[0]!.from.section).toContain(section.replace(/[A-Z]$/, ""));
    }
  });

  it("has written only JSON-RPC 2.0 messages to stdout, and no token anywhere", () => {
    const lines = stdout.split("\n").filter((line) => line.trim());
    for (const line of lines) {
      const parsed = JSON.parse(line) as Rpc;
      expect(parsed.jsonrpc).toBe("2.0");
    }
    // Every message on stdout is a response to one of our ids.
    expect(messages().every((m) => typeof m.id === "number")).toBe(true);
    expect(stdout).not.toContain(ENV_TOKEN);
    expect(stderr).not.toContain(ENV_TOKEN);
  });

  it("exits cleanly with code 0 when stdin closes", async () => {
    child.stdin.end();
    const result = await Promise.race([
      exit,
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 15_000)),
    ]);
    expect(result).toEqual({ code: 0, signal: null });
  }, 20_000);
});
