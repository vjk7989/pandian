// HTTP layer for the MCP server: the same tools as `npm run mcp:stdio`, for a
// client that prefers a URL (`claude mcp add --transport http pandian
// http://127.0.0.1:<port>/api/mcp`). Stateless: each POST builds a server for
// the signed-in user, answers one JSON-RPC exchange and discards it.

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { Router, type ErrorRequestHandler } from "express";

import { safeError } from "../../lib/safeError";
import { createServerSupabase } from "../../lib/supabase";
import { getUserApiKeys } from "../../lib/providerCredentials";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute } from "../../middleware/asyncRoute";
import { createMcpServer } from "./mcpServer.service";

export const mcpServerRouter = Router();

/** A JSON-RPC error body, with a fixed message. */
const rpcError = (code: number, message: string) => ({
  jsonrpc: "2.0",
  error: { code, message },
  id: null,
});

mcpServerRouter.use(requireAuth);

// A stateless server has no session to resume or end.
mcpServerRouter.all("/", (req, res, next) => {
  if (req.method === "POST") return next();
  res.setHeader("Allow", "POST");
  res.status(405).json(rpcError(-32000, "Method not allowed."));
});

mcpServerRouter.post(
  "/",
  express.json({ limit: "1mb" }),
  asyncRoute(async (req, res) => {
    const userId = res.locals.userId as string;
    const userEmail = (res.locals.userEmail as string | undefined) ?? null;
    // One message per HTTP request keeps the rate limit meaningful: a batch
    // would run any number of tool calls on one hit.
    if (Array.isArray(req.body)) {
      return void res.status(400).json(rpcError(-32600, "Batch requests are not supported."));
    }
    const db = createServerSupabase();
    const server = createMcpServer({
      loadKeys: async () => {
        const keys = await getUserApiKeys(userId, db);
        return { indiankanoon: keys.indiankanoon, firecrawl: keys.firecrawl };
      },
      documents: { db, userId, userEmail },
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP request failed", safeError(error));
      if (!res.headersSent) res.status(500).json(rpcError(-32603, "Internal error."));
    }
  }),
);

// A body the parser rejects is the client's mistake: a JSON-RPC error with the
// parser's own 4xx status, not the app's 500 and error report. Only a real
// server error goes on to the app's handler.
const mcpErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const { status, type } = (error ?? {}) as { status?: number; type?: string };
  if (type === "entity.parse.failed") {
    return void res.status(400).json(rpcError(-32700, "Parse error."));
  }
  if (typeof status === "number" && status >= 400 && status < 500) {
    return void res
      .status(status)
      .json(rpcError(-32600, status === 413 ? "Request too large." : "Invalid request."));
  }
  next(error);
};
mcpServerRouter.use(mcpErrorHandler);
