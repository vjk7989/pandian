// How src/mcpStdio.ts finds the Indian Kanoon token and Firecrawl key (AC 3).
// The entry is imported with its transport and server replaced, so the
// loadKeys it hands to createMcpServer can be driven directly.
//
// Precedence, as implemented: a key saved for the local user wins; the
// environment fills any key the database does not have, and is the whole
// answer when the database cannot be reached. Keys are read on every call.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerDeps } from "../mcpServer.service";

const h = vi.hoisted(() => ({
  deps: null as McpServerDeps | null,
  connects: 0,
  createServerSupabase: vi.fn(),
  ensureLocalUser: vi.fn(),
  getUserApiKeys: vi.fn(),
}));

vi.mock("../../../mcpStdioGuard", () => ({}));
vi.mock("../../../instrument", () => ({}));
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: class {},
}));
vi.mock("../mcpServer.service", () => ({
  createMcpServer: (deps: McpServerDeps) => {
    h.deps = deps;
    return {
      connect: async () => {
        h.connects++;
      },
    };
  },
}));
vi.mock("../../../lib/supabase", () => ({ createServerSupabase: h.createServerSupabase }));
vi.mock("../../../lib/localUser", () => ({ ensureLocalUser: h.ensureLocalUser }));
vi.mock("../../../lib/providerCredentials", () => ({ getUserApiKeys: h.getUserApiKeys }));

const STORED = "ik-stored-token-111";
const ENV = "ik-env-token-222";
const DB = { fake: "db" };

let errors: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await import("../../../mcpStdio.js");
  // main() runs on import; wait for it to hand over its deps.
  for (let i = 0; i < 100 && !h.deps; i++) await new Promise((r) => setTimeout(r, 5));
});

beforeEach(() => {
  h.createServerSupabase.mockReset().mockReturnValue(DB);
  h.ensureLocalUser.mockReset().mockResolvedValue({ id: "local-user" });
  h.getUserApiKeys.mockReset();
  vi.stubEnv("INDIANKANOON_API_TOKEN", ENV);
  vi.stubEnv("FIRECRAWL_API_KEY", "fc-env");
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  errors.mockRestore();
});

const loadKeys = () => h.deps!.loadKeys();

describe("src/mcpStdio.ts loadKeys", () => {
  it("connects the server to a stdio transport on start", () => {
    expect(h.deps).not.toBeNull();
    expect(h.connects).toBe(1);
  });

  it("uses the local user's stored keys over the environment", async () => {
    h.getUserApiKeys.mockResolvedValue({ indiankanoon: STORED, firecrawl: "fc-stored" });
    expect(await loadKeys()).toEqual({ indiankanoon: STORED, firecrawl: "fc-stored" });
    expect(h.ensureLocalUser).toHaveBeenCalledWith(DB);
    expect(h.getUserApiKeys).toHaveBeenCalledWith("local-user", DB);
  });

  it("fills a key the database lacks from the environment", async () => {
    h.getUserApiKeys.mockResolvedValue({ indiankanoon: null, firecrawl: "" });
    expect(await loadKeys()).toEqual({ indiankanoon: ENV, firecrawl: "fc-env" });
  });

  it("uses the environment when the database is not configured", async () => {
    h.createServerSupabase.mockImplementation(() => {
      throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be set");
    });
    expect(await loadKeys()).toEqual({ indiankanoon: ENV, firecrawl: "fc-env" });
  });

  it("uses the environment when the database is unreachable, without logging a token", async () => {
    h.ensureLocalUser.mockRejectedValue(
      new Error(`connect ECONNREFUSED 127.0.0.1:54321 apikey=${STORED} token=${ENV}`),
    );
    expect(await loadKeys()).toEqual({ indiankanoon: ENV, firecrawl: "fc-env" });
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("MCP could not load saved keys");
    expect(logged).not.toContain(STORED);
    expect(logged).not.toContain(ENV);
  });

  it("returns nulls when neither the database nor the environment has a key", async () => {
    vi.stubEnv("INDIANKANOON_API_TOKEN", "   ");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    h.getUserApiKeys.mockRejectedValue(new Error("down"));
    expect(await loadKeys()).toEqual({ indiankanoon: null, firecrawl: null });
  });

  it("trims environment keys", async () => {
    vi.stubEnv("INDIANKANOON_API_TOKEN", `  ${ENV}\n`);
    h.getUserApiKeys.mockRejectedValue(new Error("down"));
    expect((await loadKeys()).indiankanoon).toBe(ENV);
  });

  it("reads the keys again on every call, so a token saved after start is picked up", async () => {
    h.getUserApiKeys
      .mockResolvedValueOnce({ indiankanoon: null, firecrawl: null })
      .mockResolvedValueOnce({ indiankanoon: STORED, firecrawl: null });
    vi.stubEnv("INDIANKANOON_API_TOKEN", "");
    expect((await loadKeys()).indiankanoon).toBeNull();
    expect((await loadKeys()).indiankanoon).toBe(STORED);
    expect(h.getUserApiKeys).toHaveBeenCalledTimes(2);
  });
});
