// Stdio MCP server: Pandian's Indian legal tools for a local coding CLI.
//
//   claude mcp add pandian -- node /path/to/backend/dist/mcpStdio.js
//
// stdout is the protocol; every log goes to stderr (see ./mcpStdioGuard).
import "./mcpStdioGuard";
import "./instrument";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ensureLocalUser } from "./lib/localUser";
import { getUserApiKeys } from "./lib/providerCredentials";
import { createServerSupabase } from "./lib/supabase";
import { safeError } from "./lib/safeError";
import { createMcpServer } from "./modules/mcp-server/mcpServer.service";

/**
 * The local user's Indian Kanoon token and Firecrawl key, as the chat tools
 * read them. Without a reachable database, INDIANKANOON_API_TOKEN and
 * FIRECRAWL_API_KEY in the environment are used instead.
 */
async function loadKeys() {
  const fromEnv = {
    indiankanoon: process.env.INDIANKANOON_API_TOKEN?.trim() || null,
    firecrawl: process.env.FIRECRAWL_API_KEY?.trim() || null,
  };
  try {
    const db = createServerSupabase();
    const keys = await getUserApiKeys((await ensureLocalUser(db)).id, db);
    return {
      indiankanoon: keys.indiankanoon || fromEnv.indiankanoon,
      firecrawl: keys.firecrawl || fromEnv.firecrawl,
    };
  } catch (error) {
    console.error("MCP could not load saved keys; using the environment", safeError(error));
    return fromEnv;
  }
}

async function main(): Promise<void> {
  const server = createMcpServer({ loadKeys });
  await server.connect(new StdioServerTransport());
  console.error("Pandian MCP server ready on stdio");
}

main().catch((error) => {
  console.error("Pandian MCP server failed to start", safeError(error));
  process.exit(1);
});
