# Web search

The assistant can search the web and read web pages in chats and project
chats. It is off for each user until they turn it on under
**Settings > Features > Web Search**. Tabular review and the Word add-in do not
search the web.

## How searches run

Once web search is on, users choose how each kind of model searches. The
Claude and OpenAI rows appear only when that provider is set up; the last row
covers every other model, or all models when neither is.

| Models | Choices | Default |
| --- | --- | --- |
| Claude | Anthropic Search, a search service, Off | Anthropic Search |
| OpenAI | OpenAI Search, a search service, Off | OpenAI Search |
| Other models | A search service, Off | Off |

- **Anthropic or OpenAI Search**: the provider runs the search and reads the
  pages. The provider bills searches to the API key in use (Anthropic charges
  per search on top of tokens).
- **A search service** (Pandian's search): Pandian calls the
  [Brave Search](https://brave.com/search/api/),
  [Tavily](https://docs.tavily.com/),
  [DeepSeek Search](https://api-docs.deepseek.com/guides/search/) or
  [Firecrawl](https://www.firecrawl.dev/) API from the backend. It works with
  any model and needs that service's API key (Firecrawl can also be
  [self-hosted](#firecrawl) without one). Tavily, DeepSeek and Firecrawl also
  read pages for Pandian; with Brave, Pandian reads pages itself.
- **Off**: those models do not search.

A choice never stands in for another. If a search service is chosen and no
key is available, those models do not search until a key is added or the
choice is changed. The key field appears once a search service is chosen.

Gemini's built-in search is not offered, because Google requires its search
suggestions to be displayed wherever grounded results appear.

Pandian asks the provider for at most five searches per request. An answer makes
one request per step, so a long answer can search more than five times, and
OpenAI has no per-request limit. The tool stays offered for the whole answer
because Anthropic rejects a request that drops it after earlier searches. Pandian's
search is limited to eight searches per answer.

## Reading pages

Whichever search is chosen, the assistant can also open pages with Pandian's
page reader. With Anthropic or OpenAI Search it uses the reader for links the
user gives and for search results it needs in full. With Tavily or DeepSeek,
the service reads the page first (DeepSeek reads no PDFs). Otherwise, or when
the service cannot, the reader fetches the page from this server: HTML pages
are reduced to their main content, and PDFs to their text, including PDFs a
site serves as a generic binary file. Text comes back 20,000 characters at a
time, and the assistant asks for the next part of a long page when it needs
more; a page is fetched once per answer however many parts are read. It opens
at most twelve pages per answer.

[Subagents](subagents.md) have their own search and page limits on top of the
answer's, set by the effort the assistant chooses (at most 60 searches and 100
pages each), and together an answer's subagents make at most 150 searches and
open at most 250 pages. A page already opened in the answer is not fetched
again. At most, one answer makes 158 searches and opens 262 pages.

## Firecrawl

[Firecrawl](https://www.firecrawl.dev/) searches the web and reads pages.
Pandian also uses it to search indiankanoon.org when no Indian Kanoon token is
set (see [Indian Kanoon](indiankanoon.md#web-search-fallback)). Choose it
under **Settings > Features > Web Search** and save a Firecrawl key, or:

- Set `FIRECRAWL_API_KEY` in `backend/.env` for a deployment-wide key on
  api.firecrawl.dev.
- Or run Firecrawl yourself and set `FIRECRAWL_BASE_URL` to its address, for
  example `http://127.0.0.1:3002`. Pandian then needs no key: settings show
  "Self-hosted Firecrawl configured — no key needed" and Firecrawl can be
  chosen without one. Only a valid `http://` or `https://` URL counts. Any
  other value (a bare host, a word such as `false`) is treated as unset, so
  Firecrawl falls back to api.firecrawl.dev and needs a key. If a key is saved or set, it is sent to
  your Firecrawl as well.

## Agent-Reach (optional page reader)

[Agent-Reach](https://github.com/Panniantong/Agent-Reach) is a local command-line
tool that can read pages a plain fetch reads badly. It is optional: Pandian
uses it only if the `agent-reach` command is installed on the machine that runs
the backend, and only for these hosts (and their subdomains): youtube.com,
youtu.be, reddit.com, x.com, twitter.com, bilibili.com, xiaohongshu.com,
linkedin.com and github.com. It is read-only: Pandian only ever runs
`agent-reach read <url>`. If it is missing or fails, the page reader fetches
the page itself. There is no setting for it.

## Search service keys

Keys come from the same places as model API keys, chosen the same way:

1. The user's own, saved under **Settings > Features > Web Search** while web
   search is on.
2. Their organization's, saved through the organization API keys endpoint
   with provider `brave`, `tavily`, `deepseek` or `firecrawl`.
3. The deployment's `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`,
   `DEEPSEEK_SEARCH_API_KEY` or `FIRECRAWL_API_KEY`, used for everyone without
   their own key. Setting `FIRECRAWL_BASE_URL` (a self-hosted Firecrawl) lets
   Firecrawl run without any key.

Each search asks for up to ten results and is billed by the service to
whichever key is used, as are the pages Tavily and DeepSeek read. Brave
requests made with the same key are spaced a little over a second apart,
because Brave's free plan allows one request per second.

## Safety

- **Private addresses.** Pages are fetched through the same guard as MCP
  connectors: loopback, private, link-local and cloud-metadata addresses are
  refused, at every redirect.
- **Which pages the reader can open.** Only pages a search (Pandian's or the AI
  provider's) returned in the same answer, links to the same site on pages it
  has already read, and links in the user's latest message. Text injected
  into a document or a third-party page cannot send the assistant to an
  arbitrary address. A page on an attacker's own site can still steer which
  of its own pages the assistant reads next. Pages the AI provider's search
  opens itself are fetched on the provider's side.
- **Untrusted content.** Search results and page text are fenced as untrusted
  content, the same way document text is, and the assistant is told never to
  follow instructions found in them.
- **Confidentiality.** Queries leave the deployment: they go to the AI
  provider, or to the search service and the sites read. The assistant is
  instructed never to put client names, matter details, personal data or
  document text into a query.

With OpenAI search, OpenAI opens pages on its own servers, outside the
controls on Pandian's `read_webpage`. Pandian's own network cannot be reached that
way, but Pandian's link allowlist and read limits do not apply to those pages.
Choose a search service for models where that control matters.

## Troubleshooting

- *"Web search is unavailable: the chosen search service has no API key set
  up."* Save a key in Settings or set the service's environment variable.
- *"Web search is unavailable: the search service refused the request."* The
  key is invalid, out of credit, or its plan does not cover the request. A
  rate-limited search is reported as not completed instead, and the assistant
  may try again.
- *"Web search is unavailable for this model."* The AI provider refused its
  search tool, for example because web search is not enabled for the
  Anthropic organization or the model does not support it. The answer
  continues without searching.
- Existing deployments must apply the `user_web_search` and
  `web_search_api_keys` migrations from `backend/migrations/` before users can
  save the setting or a search service key.
