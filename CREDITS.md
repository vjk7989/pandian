# Credits

## Based on Mike

Pandian is based on **Mike** by Open Legal Products, Inc., released under the
MIT License. Mike is the application Pandian started from; Pandian adapts it for
Indian advocates and runs it as a local, single-user tool. The upstream
copyright and permission notice is kept here as the MIT License requires, and
in [LICENSE](LICENSE):

> MIT License
>
> Copyright (c) 2026 Open Legal Products, Inc.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The system workflows are the content of the upstream
[mike-workflows](https://github.com/Open-Legal-Products/mike-workflows)
repository, which keeps its own license.

## Services and tools Pandian works with

| Project | How Pandian uses it |
| --- | --- |
| [Indian Kanoon](https://indiankanoon.org/) and its [API](https://api.indiankanoon.org/) | Search and full text of Indian judgments, with your own API token. Judgments remain the property of their courts and the service is Indian Kanoon's. |
| [Firecrawl](https://www.firecrawl.dev/) | Optional web search and page reading, hosted or self-hosted; also the fallback for Indian Kanoon searches when no token is set. |
| [Agent-Reach](https://github.com/Panniantong/Agent-Reach) | Optional local, read-only reader for web pages (`agent-reach read`). |
| [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-typescript) | Runs the `cli/claude` model backend on your own Claude Code login. |
| [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) | MCP connectors, and Pandian's own MCP server. |

## Open-source credits

Pandian is built with the work of open-source maintainers and contributors.
Thank you for making these projects available and for the care that goes into
them.

This page highlights the projects behind Pandian's document tools,
applications, infrastructure, and development workflow, including optional
local integrations.

## Documents and spreadsheets

| Project | How Pandian uses it |
| --- | --- |
| [LibreOffice](https://www.libreoffice.org/) | Server-side office-document conversion, including PDF renditions. |
| [libreoffice-convert](https://github.com/elwerene/libreoffice-convert) | Node.js integration with LibreOffice's conversion tools. |
| [PDF.js](https://github.com/mozilla/pdf.js) | PDF viewing in the browser and PDF text extraction on the backend through `pdfjs-dist`. |
| [EigenPal DOCX Editor](https://github.com/eigenpal/docx-editor) | Browser-based Word document viewing and editing through `@docx-editor.dev/core`, `@docx-editor.dev/react`, and the packaged fonts. The backend runs the same core headlessly to record the assistant's document edits as tracked changes. |
| [Mammoth](https://github.com/mwilliamson/mammoth.js) | Extracting content from Word documents. |
| [docx](https://github.com/dolanmiu/docx) | Creating Word documents. |
| [FortuneSheet](https://github.com/ruilisi/fortune-sheet) | Interactive spreadsheet viewing and editing. |
| [LuckyExcel](https://github.com/dream-num/Luckyexcel) | Importing Excel workbooks into the spreadsheet viewer. |
| [SheetJS Community Edition](https://git.sheetjs.com/sheetjs/sheetjs) | Reading and processing spreadsheet data on the backend. |
| [ExcelJS](https://github.com/exceljs/exceljs) | Building Excel workbook exports. |
| [JSZip](https://github.com/Stuk/jszip) | Reading and writing ZIP-based document packages. |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | Parsing document XML. |
| [Defuddle](https://github.com/kepano/defuddle) | Extracting the main content of web pages the assistant reads. |
| [linkedom](https://github.com/WebReflection/linkedom) | Parsing web pages on the backend. |

## Application and interface

| Project | How Pandian uses it |
| --- | --- |
| [Node.js](https://nodejs.org/) | JavaScript runtime for the backend and application tooling. |
| [TypeScript](https://www.typescriptlang.org/) | Typed application code across the web app, backend, and Word add-in. |
| [React](https://react.dev/) | User interfaces for the web app and Word add-in. |
| [Next.js](https://nextjs.org/) | Web application framework. |
| [Express](https://expressjs.com/) | Backend HTTP API. |
| [Tailwind CSS](https://tailwindcss.com/) | Shared styling and design tokens. |
| [shadcn/ui](https://ui.shadcn.com/) and [Radix Primitives](https://www.radix-ui.com/primitives) | Reusable interface components and accessible interactions. |
| [Lucide](https://lucide.dev/) | Interface icons. |
| [Lobe Icons](https://github.com/lobehub/lobe-icons) | Provider logos vendored from `@lobehub/icons-static-svg` 1.95.1 (MIT); license in `frontend/public/icons/providers/`. Brand marks belong to their respective owners. |
| [Tiptap](https://github.com/ueberdosis/tiptap) and [ProseMirror](https://prosemirror.net/) | Rich-text editing in the web app and Word add-in. |
| [react-markdown](https://github.com/remarkjs/react-markdown), [remark](https://github.com/remarkjs/remark), and [rehype](https://github.com/rehypejs/rehype) | Rendering Markdown, tables, and formatted assistant responses. |
| [Marked](https://github.com/markedjs/marked) | Markdown parsing. |
| [KaTeX](https://katex.org/) | Mathematical notation. |
| [DOMPurify](https://github.com/cure53/DOMPurify) | Sanitizing HTML content. |
| [Recharts](https://recharts.org/) | Charts and data visualization. |

## AI, data, and infrastructure

| Project | How Pandian uses it |
| --- | --- |
| [Pi](https://github.com/earendil-works/pi) | Desktop model streaming and recovery of local chat writes. |
| [AI SDK](https://github.com/vercel/ai) | Language-model integrations, streaming, and tool calls. |
| [Pi](https://github.com/earendil-works/pi) (`pi-schema`, `pi-codemode`) and [quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi) | Checking tool-call arguments against their schemas, and the sandbox that runs `run_script`. |
| [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | Connections to MCP tools and servers. |
| [Ollama](https://github.com/ollama/ollama) | Optional local language-model inference. |
| [Zod](https://github.com/colinhacks/zod) | Runtime schema validation. |
| [PostgreSQL](https://www.postgresql.org/) | Persistent application data. |
| [Supabase](https://github.com/supabase/supabase) and [Supabase Auth](https://github.com/supabase/auth) | Database tooling, authentication, and client libraries. |
| [PostgREST](https://github.com/PostgREST/postgrest) | REST access to PostgreSQL in the local stack. |
| [Redis](https://github.com/redis/redis), [BullMQ](https://github.com/taskforcesh/bullmq), and [ioredis](https://github.com/redis/ioredis) | Background queues and their Redis transport. |
| [RustFS](https://github.com/rustfs/rustfs) | S3-compatible object storage in the local stack. |
| [AWS SDK for JavaScript](https://github.com/aws/aws-sdk-js-v3) | Access to S3-compatible document storage. |
| [NGINX](https://github.com/nginx/nginx) | Gateway routing in the local stack. |
| [Mailpit](https://github.com/axllent/mailpit) | Capturing email during local development. |
| [Sentry JavaScript SDKs](https://github.com/getsentry/sentry-javascript) | Error reporting across the backend, web app, and Word add-in. |
| [Undici](https://github.com/nodejs/undici) | Backend HTTP requests. |

## Development and testing

| Project | How Pandian uses it |
| --- | --- |
| [Vitest](https://vitest.dev/) | Unit and integration tests. |
| [Testing Library](https://testing-library.com/) and [jsdom](https://github.com/jsdom/jsdom) | Component and browser-DOM tests. |
| [Playwright](https://playwright.dev/) | Browser end-to-end tests. |
| [axe-core](https://github.com/dequelabs/axe-core) | Automated accessibility checks. |
| [SuperTest](https://github.com/ladjs/supertest) | HTTP API integration tests. |
| [Stryker](https://stryker-mutator.io/) | Mutation testing. |
| [Ladle](https://ladle.dev/) | Component catalog and isolated UI previews. |
| [ESLint](https://eslint.org/) and [Prettier](https://prettier.io/) | Code quality and formatting tools. |
| [Vite](https://vite.dev/), [webpack](https://webpack.js.org/), and [PostCSS](https://postcss.org/) | Development servers, bundling, and CSS processing. |
| [OpenNext](https://opennext.js.org/) | Cloudflare deployment support for the web app. |
| [Office Add-in tooling](https://github.com/OfficeDev/Office-Addin-Scripts) | Local development and debugging for the Word add-in. |

## Dependency details

We also thank the authors of the many supporting and transitive dependencies
that these projects rely on. This is a curated acknowledgment, rather than a
complete dependency inventory. Direct dependencies are recorded in the
[root](package.json), [frontend](frontend/package.json),
[backend](backend/package.json), and [Word add-in](word-addin/package.json)
package manifests; their lockfiles record resolved JavaScript dependencies.
The [Compose stack](docker-compose.yml) and application Dockerfiles also record
system and service dependencies.

Each third-party project retains its own license and copyright notices. Refer
to the license and notice files distributed with the versions in use. Please
keep this page current when adding or replacing a significant dependency.
