// Pandian's Indian legal tools as an MCP server, so a coding CLI (Claude Code,
// Antigravity, Codex, Gemini CLI, ...) can call them. This module builds the
// server; a transport (stdio today, see src/mcpStdio.ts) is attached by the
// caller. Nothing here touches Express or the database: the caller supplies
// how to load the Indian Kanoon token and Firecrawl key.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  INDIANKANOON_COURT_FILTERS,
  IndianKanoonError,
  searchIndianKanoonCaseLaw,
  verifyIndianKanoonCitations,
} from "../../lib/indiankanoon";
import { safeError } from "../../lib/safeError";
import type { Db } from "../../lib/supabase";
import { findDocumentText } from "../documents/documents.service";
import {
  comparePassage,
  runComputeLimitation,
  runMapStatuteSection,
} from "../chat/chat.service";

/** The keys the case-law tools run on; either may be absent. */
export type McpServerKeys = {
  indiankanoon?: string | null;
  firecrawl?: string | null;
};

export type McpServerDeps = {
  /** Called for each case-law tool call, so a token saved later is picked up. */
  loadKeys: () => Promise<McpServerKeys>;
  /**
   * The signed-in user, for the one tool that needs one: document search. Only
   * the HTTP server has a user; without this the tool is not offered.
   */
  documents?: { db: Db; userId: string; userEmail: string | null };
};

const SNIPPET_CHARS = 300;

const FAILED = "The tool failed. Try again.";

const ok = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
const toolError = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

/**
 * A tool result that may carry the library's own `error` string. A bare error
 * is its text; one with more fields (a code, the valid articles) goes whole as
 * JSON, so the caller can correct itself.
 */
function fromResult(value: unknown): CallToolResult {
  const error = (value as { error?: unknown } | null)?.error;
  if (typeof error !== "string") return ok(value);
  const structured = Object.keys(value as object).length > 1;
  return toolError(structured ? JSON.stringify(value) : error);
}

function fromJsonString(json: string): CallToolResult {
  return fromResult(JSON.parse(json));
}

/**
 * Run a tool body. The libraries' own errors carry repo-authored messages; any
 * other failure becomes fixed text, with only a redacted category logged (to
 * stderr: stdout belongs to the protocol).
 */
async function guarded(run: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof IndianKanoonError) return toolError(error.message);
    console.error("MCP tool failed", safeError(error));
    return toolError(FAILED);
  }
}

/** DD/MM/YYYY naming a real calendar day. */
const isRealDate = (value: string): boolean => {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return false;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};
const date = z.string().refine(isRealDate, "Use a real date as DD/MM/YYYY.").optional();

/** The MCP server, with every tool registered and no transport attached. */
export function createMcpServer(deps: McpServerDeps): McpServer {
  const server = new McpServer({ name: "pandian-india-legal", version: "1.0.0" });
  const readOnly = { readOnlyHint: true, openWorldHint: true };

  server.registerTool(
    "case_search",
    {
      title: "Search Indian case law",
      description:
        "Search Indian case law (Indian Kanoon). Optionally restrict by court and by filing date range (DD/MM/YYYY).",
      inputSchema: {
        query: z.string().trim().min(1).max(500),
        court: z.enum(INDIANKANOON_COURT_FILTERS).optional(),
        filedAfter: date,
        filedBefore: date,
      },
      annotations: readOnly,
    },
    (args) =>
      guarded(async () => {
        const keys = await deps.loadKeys();
        return fromResult(
          await searchIndianKanoonCaseLaw({
            ...args,
            apiToken: keys.indiankanoon,
            firecrawlKey: keys.firecrawl,
          }),
        );
      }),
  );

  server.registerTool(
    "lookup_citation",
    {
      title: "Verify Indian case citations",
      description:
        "Check whether each citation names a real Indian judgment, and return the matching case. Never treat an unmatched citation as real.",
      inputSchema: { citations: z.array(z.string().trim().min(1).max(300)).min(1).max(50) },
      annotations: readOnly,
    },
    (args) =>
      guarded(async () => {
        const keys = await deps.loadKeys();
        return fromResult(
          await verifyIndianKanoonCitations({
            citations: args.citations,
            apiToken: keys.indiankanoon,
            firecrawlKey: keys.firecrawl,
          }),
        );
      }),
  );

  server.registerTool(
    "compare_passage",
    {
      title: "Compare a passage with a judgment",
      description:
        "Check whether a quoted passage appears in an Indian judgment, named by citation or Indian Kanoon case id. Reports exact, close or not_found; never a match it did not find.",
      inputSchema: {
        citation: z.string().trim().min(1).max(300).optional(),
        case_id: z.number().int().positive().optional(),
        passage: z.string().trim().min(1).max(5000),
      },
      annotations: readOnly,
    },
    (args) =>
      guarded(async () => {
        const keys = await deps.loadKeys();
        const { result } = await comparePassage({
          citation: args.citation,
          caseId: args.case_id,
          passage: args.passage,
          apiToken: keys.indiankanoon,
          firecrawlKey: keys.firecrawl,
        });
        return fromResult(result);
      }),
  );

  server.registerTool(
    "map_statute_section",
    {
      title: "Map an Indian statute section",
      description:
        "Map a section between the old and new criminal codes, either direction: IPC and BNS, CrPC and BNSS, Indian Evidence Act and BSA.",
      inputSchema: {
        act: z.string().trim().min(1).max(100),
        section: z.string().trim().min(1).max(100),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => guarded(() => fromJsonString(runMapStatuteSection(args))),
  );

  server.registerTool(
    "compute_limitation",
    {
      title: "Compute a limitation date",
      description:
        "Compute the last date to sue or appeal under the Limitation Act, 1963, for a Schedule article. Do not calculate limitation dates by hand.",
      inputSchema: {
        article: z.string().trim().min(1).max(100),
        start_date: z.string().trim().min(1).max(100),
        closed_days: z.array(z.string().max(20)).max(366).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => guarded(() => fromJsonString(runComputeLimitation(args))),
  );

  const docs = deps.documents;
  if (docs) {
    server.registerTool(
      "search_documents",
      {
        title: "Search my documents",
        description:
          "Search the text of the user's own documents, in one matter (project) or in their library. Returns document ids, titles and short snippets, not whole documents.",
        inputSchema: {
          query: z.string().trim().min(2).max(500),
          project_id: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(20).optional(),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      (args) =>
        guarded(async () => {
          const found = await findDocumentText(docs.db, {
            userId: docs.userId,
            userEmail: docs.userEmail,
            scope: args.project_id ? "project" : "library",
            projectId: args.project_id,
            query: args.query,
            limit: args.limit,
          });
          if (!found.ok) {
            return toolError(found.kind === "validation" ? found.detail : FAILED);
          }
          return ok({
            matches: found.data.matches.map((m) => ({
              document_id: m.document_id,
              title: m.filename,
              project_id: args.project_id ?? null,
              library_kind: m.library_kind,
              snippet: m.excerpt.slice(0, SNIPPET_CHARS),
            })),
            more: found.data.next_offset !== null,
          });
        }),
    );
  }

  return server;
}
