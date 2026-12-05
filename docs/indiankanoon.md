# Indian Kanoon integration

Pandian can use Indian Kanoon for US case-law citation verification, case fetching,
targeted opinion search, and case-law panels in assistant responses.

## Enable live access

Indian Kanoon is a connector, and like every connector it is per workspace
(see [Connectors](connectors.md#workspace-availability)). A user adds it from
**Settings > Connectors > Discover > Indian Kanoon** by saving their own API
token for the selected workspace; Pandian stores it encrypted in
`user_indiankanoon_connections`, separately for Personal and each
organization. An organization can also hold a token for its members, which
its admins save with its other API keys; it takes precedence over a member's
own token in that organization. A member's token for an organization is a
connector they set up in that workspace, so it is still used there even though
their personal model-provider keys never are. There is no deployment-wide
token: `INDIANKANOON_API_TOKEN` is no longer read from `backend/.env`.

Once added, Indian Kanoon appears under **Installed**. Its switch turns case-law
research on or off for that workspace, and **Manage** replaces or deletes the
user's own token. The assistant is given the Indian Kanoon tools in assistant
and project chats only while the workspace's switch is on and the connector is
installed there. Tabular review and the Word add-in do not offer it. Opening a
cited case uses the token of the workspace the citation came from.

The `20261022_01_workspace_connectors.sql` migration copies each user's
existing token and switch to Personal and to every team organization they
belong to, so research keeps working where it worked before.

Fresh databases created from `backend/schema.sql` already include the required
Indian Kanoon tables. Existing deployments must apply the matching dated
migration from `backend/migrations/` before enabling the integration.

Live requests remain subject to Indian Kanoon's API limits.

## Web-search fallback

Without an Indian Kanoon token, or when Indian Kanoon rejects it, Pandian can
search indiankanoon.org through Firecrawl (a saved Firecrawl key or a
self-hosted `FIRECRAWL_BASE_URL`). Those results are marked as web search and
are less authoritative; reading a full judgment needs the Indian Kanoon token.

## Troubleshooting

If tools report a missing token, add Indian Kanoon with a token under
**Settings > Connectors**. A token in `backend/.env` is ignored.

If tools report that Indian Kanoon rejected the token, replace it under
**Settings > Connectors**.
