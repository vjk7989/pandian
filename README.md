# Pandian

![Pandian](docs/assets/link-image.jpg)

Pandian is the legal OS for Indian advocates: an open-source AI assistant for
reading documents, drafting, and legal research under Indian law. It is a
white-label of an open-source legal AI project by Open Legal Products (see
[CREDITS.md](CREDITS.md)), adapted for Indian practice and set up to run on your
own machine.

It combines a Next.js frontend, an Express backend, Supabase Postgres and
object storage, and a Microsoft Word add-in.

![Pandian assistant home screen](docs/assets/pandian-home.png)

## What it does

- **Indian Kanoon case search.** The assistant searches judgments, reads them,
  and cites them with a link to the judgment. It needs your own
  [Indian Kanoon API](https://api.indiankanoon.org/) token (paid per request).
  See [Indian Kanoon](docs/indiankanoon.md).
- **Citation check of case files.** Give it a pleading or a case file and it
  checks every SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC and High Court
  neutral citation against Indian Kanoon, and flags references to repealed
  sections.
- **Passage comparison.** Check whether a passage someone attributes to a
  judgment is really in it (exact, close, or not found).
- **Statute mapping.** IPC to BNS, CrPC to BNSS, and Evidence Act to BSA, both
  ways. The table is a subset (253 rows: IPC to BNS 112, CrPC to BNSS 79, Evidence
  Act to BSA 62) taken from the MHA/BPR&D
  comparative tables; check each mapping against the Gazette text before relying
  on it.
- **Limitation calculator.** Computes the last date to sue or appeal under the
  Limitation Act, 1963 for common Schedule articles, including the section 4
  extension when the last day is a closed day. The extension applies only to
  the closed dates you give it; weekends and court holidays are not detected.
- **Indian drafting templates.** Legal notice, vakalatnama, affidavit, writ
  petition, SLP synopsis and bail application.
- **Indian conventions.** Dates as DD/MM/YYYY, amounts in rupees with lakh and
  crore grouping, and Indian legal English in the assistant's answers.
- Review documents and apply suggested edits as tracked changes, run
  reusable workflows and tabular reviews, organise matters, and work from
  Microsoft Word with the task-pane add-in.
- Use Claude, Gemini, OpenAI, an OpenAI-compatible endpoint, a model on your
  own machine through Ollama, or a coding CLI you have signed in to. See
  [Model backends](docs/model-backends.md).
- Expose its Indian legal tools to other assistants as an MCP server. See
  [MCP server](docs/mcp-server.md).

Pandian is a drafting and research aid. It does not give legal advice. An
advocate must check every citation, section and date before relying on it.

## Single-user mode: read this first

Pandian runs in **single-user local mode** by default. There is **no login**:
every request is treated as coming from one built-in local user, so anyone who
can reach the server has full access to all documents and settings.

- The backend binds to `127.0.0.1`, and Docker Compose publishes every port on
  `127.0.0.1` only. Keep it that way on a shared or office network.
- Do not expose Pandian to a network (a LAN, a VPN, the internet) unless you
  set `PANDIAN_ALLOW_REMOTE=1` **and** `PANDIAN_ALLOWED_HOSTS` to the host
  names you serve **and** put your own authenticating reverse proxy in front.
  `PANDIAN_ALLOW_REMOTE` alone gives full access to whoever reaches the port.
- To restore multi-user login, set `PANDIAN_SINGLE_USER=0`. Accounts, ownership
  checks and organisations then work as in the upstream project.

See [Deployment](docs/deployment.md#network-exposure-and-single-user-mode).

## Quick start (Docker Compose)

The included Docker Compose stack runs Pandian, Supabase, RustFS object
storage and local email capture without managed infrastructure.

1. Copy the local environment templates:

   ```bash
   cp .env.example .env
   cp backend/.env.example backend/.env
   ```

2. In `backend/.env`, set `DOWNLOAD_SIGNING_SECRET` and
   `USER_API_KEYS_ENCRYPTION_SECRET` to separate values generated with:

   ```bash
   openssl rand -hex 32
   ```

3. Add an Anthropic, Gemini or OpenAI API key to `backend/.env`, unless you
   plan to use Ollama or a local coding CLI exclusively.

4. Start the stack. Either run the published images by pinning a version in
   `.env`:

   ```bash
   echo "PANDIAN_IMAGE_TAG=$(cat VERSION)" >> .env
   docker compose pull && docker compose up --no-build -d
   ```

   or build everything from this checkout:

   ```bash
   docker compose up --build
   ```

5. Open [http://localhost:3000](http://localhost:3000). There is no sign-in.
   In **Settings > Connectors**, add your Indian Kanoon token to turn on case
   law research.

To stop, run `npm run stack:down` rather than `docker compose stop`: stopped
containers are never removed on their own and keep images and volumes in use.
See "Stop and clean up" in `docs/local-development.md`.

The bundled credentials and infrastructure are for local use only. See
[Local development](docs/local-development.md) for service endpoints, Ollama
setup and first-run guidance.

## Quick start (desktop app)

The desktop app (Apple Silicon Mac, Windows x64 or Linux x64) bundles the backend and its local
services, so it needs no Docker. Build it from a checkout with Node 22.19 or
newer, Go and the macOS command line tools (on Windows, Git Bash and Go; on Linux, Node and bash; see
desktop/README.md):

```bash
npm ci --prefix backend && npm ci --prefix frontend && npm ci --prefix desktop
npm run dist --prefix desktop
```

This packages `desktop/dist/mac-arm64/Pandian.app`. See
[desktop/README.md](desktop/README.md). If you use the Claude Code backend on
the desktop, Claude Code must be installed and signed in on that Mac
([Model backends](docs/model-backends.md#claude-code-cliclaude)).

### Deploy on Vercel

Pandian can run without Docker or servers of your own on Vercel with a
Marketplace Supabase project. A Vercel deployment is public. Before the first deploy, set
`PANDIAN_SINGLE_USER=0` for both the backend and the frontend (otherwise the
Host guard answers 421 on your domain), and read
[Deploy on Vercel](docs/vercel.md) first.

### Telemetry

Telemetry is **off**: no Sentry project ships with Pandian, and nothing is
sent anywhere unless you set a DSN yourself. Set `SENTRY_DSN` and
`FRONTEND_SENTRY_DSN` to report scrubbed errors (no document content, user
identities, or request data) to your own Sentry; `SENTRY_DISABLED=true` forces
it off even then. The backend's structured logs and counters are sent only if
you set `SENTRY_LOGS=on`. DSN and opt-out settings take effect at runtime for
the published images as well, because browser reports travel through the Next
server. See the
[observability guide](docs/observability.md) for the exact policy, per-runtime
variables, and the [Sentry data audit](docs/sentry-data-audit.md).

## Repository

| Path | Purpose |
| --- | --- |
| `frontend/` | Next.js web application |
| `backend/` | Express API, document processing, and database access |
| `word-addin/` | Microsoft Word task-pane add-in |
| `desktop/` | Packaged desktop app |
| `backend/schema.sql` | Complete schema for fresh databases |
| `backend/migrations/` | Dated migrations for existing deployments |
| `docker-compose.yml` | Local application and infrastructure stack |
| `docs/` | Development, deployment, testing, and feature guides |

## Documentation

- [Documentation index](docs/README.md)
- [Local development](docs/local-development.md)
- [Manual and production deployment](docs/deployment.md)
- [Indian Kanoon integration](docs/indiankanoon.md)
- [Web search](docs/web-search.md)
- [Model backends](docs/model-backends.md)
- [MCP server](docs/mcp-server.md)
- [MCP connectors](docs/connectors.md)
- [Observability and telemetry](docs/observability.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Microsoft Word add-in](word-addin/README.md)
- [Safe local testing](docs/safe-local-testing.md)
- [Preset contract templates and publisher credits](docs/preset-templates.md)
- [Contributing](CONTRIBUTING.md)
- [Credits](CREDITS.md)
- [Security policy](SECURITY.md)

## System workflows

Pandian's system assistant and tabular-review workflows are maintained in the
[`Open-Legal-Products/mike-workflows`](https://github.com/Open-Legal-Products/mike-workflows)
repository. See [Contributing](CONTRIBUTING.md#pandian-workflows) for how they
are packaged and synchronised with this application.

## License

Pandian is available under the [MIT License](LICENSE). It is based on an
open-source project by Open Legal Products, Inc.; see [CREDITS.md](CREDITS.md). Bundled
[public contract templates](docs/preset-templates.md#maintaining-the-catalog)
retain their publishers' separate licenses and notices.
