# MCP server

Pandian can act as an MCP server, so other assistants (Claude Code, Claude
Desktop and any MCP client) can use its Indian legal tools. This is separate
from [MCP connectors](connectors.md), where Pandian is the client.

The server lives in `backend/src/modules/mcp-server` and is built on the
`@modelcontextprotocol/sdk` already in the backend. It runs over stdio for a
local client and over HTTP from the running backend.

## Tools

| Tool | What it does |
| --- | --- |
| `case_search` | Search Indian Kanoon for judgments. |
| `lookup_citation` | Verify an Indian citation (SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC or High Court neutral). |
| `compare_passage` | Check whether a passage is in a judgment (exact, close or not found). |
| `map_statute_section` | Map IPC, CrPC and Evidence Act sections to BNS, BNSS and BSA, and back. |
| `compute_limitation` | Last date to sue or appeal under the Limitation Act, 1963. |
| `search_documents` | Search the text of your own documents, in one matter or in your library. HTTP only. |

`search_documents` is available only over HTTP; the stdio server offers the other
five. Case tools use your Indian Kanoon token, saved in Pandian under
**Settings > Connectors**; see [Indian Kanoon](indiankanoon.md). Without a token,
only `case_search` and `lookup_citation` fall back to Firecrawl web search, and
only if a Firecrawl key or a valid self-hosted `FIRECRAWL_BASE_URL` is set up;
`compare_passage` always needs the Indian Kanoon token, because it reads the
full judgment. Calls cost whatever Indian Kanoon charges per request.

## Over stdio (a local client)

The stdio server is for a **single-user install**: it acts as the built-in local
user (it calls `ensureLocalUser`). Build the backend, then register the server
with your client. For Claude Code:

```bash
npm run build --prefix backend
claude mcp add pandian \
  -e DOTENV_PATH=<path-to-pandian>/backend/.env \
  -- node <path-to-pandian>/backend/dist/mcpStdio.js
```

Claude Code starts the server in your project's directory, not in `backend/`, and
the backend reads its `.env` from the current directory, so without
`DOTENV_PATH` it would not find `backend/.env` (database address, keys). The
`DOTENV_PATH` setting is read by the backend's `dotenv` package (version 18; the
older name `DOTENV_CONFIG_PATH` still works). You can instead pass individual
variables with more `-e NAME=value` options.

`npm run mcp:stdio` run inside `backend/` loads `backend/.env` itself. It runs the
built server from `dist/`, so build first. The server reads your saved Indian Kanoon token and Firecrawl key from
the Pandian database as the built-in local user, so run it on the machine that
holds your Pandian data. If no token is saved, or the database cannot be
reached, it falls back to the environment: `INDIANKANOON_API_TOKEN` and
`FIRECRAWL_API_KEY` (set them in `backend/.env` or in the client's MCP
configuration). Everything it logs goes to standard error; standard output
carries only the protocol.

## Over HTTP

The running backend serves the same tools as stateless Streamable HTTP. The
backend mounts it at `/mcp`; the web app's gateway exposes it as `/api/mcp`:

```bash
claude mcp add --transport http pandian http://127.0.0.1:<port>/api/mcp
```

With the default Docker Compose setup the port is 3000 (the web app and its
`/api` gateway). Straight to the backend it is
`http://127.0.0.1:3001/mcp`. Only POST is accepted; one JSON-RPC message per
request.

In single-user mode there is no login, so anyone who can reach this URL can
call the tools and search your documents. Keep it on `127.0.0.1`. With
`PANDIAN_SINGLE_USER=0` the endpoint requires the same authentication as the
rest of the API. See [Deployment](deployment.md#network-exposure-and-single-user-mode).

## Rate limit

The HTTP endpoint is rate limited. The defaults are 600 calls per 15 minutes;
change them in `backend/.env`:

```bash
RATE_LIMIT_MCP_WINDOW_MINUTES=15
RATE_LIMIT_MCP_MAX=600
```
