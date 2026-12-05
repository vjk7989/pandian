# Indian Kanoon integration

Pandian uses [Indian Kanoon](https://indiankanoon.org/) for Indian case law:
searching judgments, reading them, verifying citations, checking the citations
in a case file, comparing a passage with a judgment, and the case panels shown
beside assistant answers.

## What the assistant can do

When case-law research is on, the assistant has these tools:

- **Search** Indian Kanoon, optionally by court (Supreme Court, High Courts,
  tribunals and others) and by date range (DD/MM/YYYY).
- **Read** a judgment and search inside it for passages it can quote. A
  judgment is cited with a link to its page on indiankanoon.org.
- **Verify citations**: SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC and High Court
  neutral citations (for example `(2017) 10 SCC 1`, `AIR 1973 SC 1461`,
  `2023 INSC 123`). Each citation gets one status:

  | Status | Meaning |
  | --- | --- |
  | Verified | The citation matched one judgment. |
  | Ambiguous | Several judgments may match; the assistant must confirm which. |
  | Not found | No judgment matched. Treat the citation as unverified. |
  | Not an Indian citation | The text is not a recognised Indian citation format. |
  | Web match | Found only by web search, not the Indian Kanoon API: less authoritative. |

- **Check a case file** (`verify_document_citations`): verify every citation in a
  document you have shared, and flag references to repealed IPC, CrPC and
  Evidence Act sections with their BNS, BNSS and BSA equivalents. At most 100
  distinct citations are checked per document, and the report says when there
  were more.
- **Compare a passage** (`compare_passage`): check whether a passage someone
  attributes to a judgment appears in it: exact, close (differences of spacing,
  case or punctuation only), or not found. A citation must verify to exactly
  one judgment first; a web match is not enough, because reading the judgment
  needs the Indian Kanoon token. Passing the judgment's `case_id` instead skips
  the citation check. Very long judgments are read only in part, and the result
  says so when that could matter.

The assistant is told to read a judgment before relying on it, to verify every
citation before citing it, and never to invent one. You should still check
every citation yourself.

## Enable live access

The API is **paid per request**; get a token at
[api.indiankanoon.org](https://api.indiankanoon.org/). Every search, judgment
read and citation check is a request on your account.

Indian Kanoon is a connector, and like every connector it is per workspace
(see [Connectors](connectors.md#workspace-availability)). Add it from
**Settings > Connectors > Discover > Indian Kanoon** by saving your API token for
the selected workspace; Pandian stores it encrypted in
`user_indiankanoon_connections` and shows it only as a mask afterwards. An
organization can also hold a token for its members, which its admins save with
its other API keys; it takes precedence over a member's own token in that
organization. There is no deployment-wide token: `INDIANKANOON_API_TOKEN` is not
read from `backend/.env`.

Once added, Indian Kanoon appears under **Installed**. Its switch turns case-law
research on or off for that workspace. Tabular review and the Word add-in do
not offer it. Opening a cited case uses the token of the workspace the citation
came from. The `20261022_01_workspace_connectors.sql` migration copies each
user's existing token and switch to Personal and to every team organization they
belong to.

Live requests remain subject to Indian Kanoon's API limits. When the API
rejects the token, is rate limited, or is unavailable, the assistant shows a
fixed message, never the service's own text.

## Web-search fallback

Without an Indian Kanoon token, or when Indian Kanoon rejects it, Pandian can
search indiankanoon.org through Firecrawl: a saved Firecrawl key, a
`FIRECRAWL_API_KEY` in `backend/.env`, or a self-hosted Firecrawl set with
`FIRECRAWL_BASE_URL` (see [Web search](web-search.md#firecrawl)). Results found
this way are marked as web search and are less authoritative. Reading the full
judgment still needs the Indian Kanoon token.

With neither a token nor Firecrawl, the case-law tools are not offered.

## Troubleshooting

If tools report a missing token, add Indian Kanoon with a token under
**Settings > Connectors**. A token in `backend/.env` is ignored.

If tools report that Indian Kanoon rejected the token, replace it under
**Settings > Connectors**.
