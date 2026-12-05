import { READ_TIMEOUT_MS, fetchJson } from "./http";
import { MAX_SEARCH_RESULTS, text, webResults } from "./results";
import type { SearchApiDeps, SearchService, WebPage } from "./types";

const FIRECRAWL_CLOUD_URL = "https://api.firecrawl.dev";

// The page reader's own limit on a page's text.
const MAX_PAGE_CHARS = 2 * 1024 * 1024;

type FirecrawlResult = { url?: unknown; title?: unknown; description?: unknown };

/** The self-hosted Firecrawl's base URL: a valid http(s) FIRECRAWL_BASE_URL, or null. */
function selfHostedBase(): string | null {
    const value = process.env.FIRECRAWL_BASE_URL?.trim();
    if (!value) return null;
    try {
        const { protocol } = new URL(value);
        return protocol === "http:" || protocol === "https:" ? value : null;
    } catch {
        return null;
    }
}

/**
 * Whether a self-hosted Firecrawl (a valid http(s) FIRECRAWL_BASE_URL) is
 * configured; it may run without a key. Anything else is treated as unset.
 */
export const firecrawlSelfHosted = () => selfHostedBase() !== null;

function firecrawlBase(): string {
    return (selfHostedBase() ?? FIRECRAWL_CLOUD_URL).replace(/\/+$/, "");
}

function post(
    path: string,
    apiKey: string | null,
    body: Record<string, unknown>,
    deps: SearchApiDeps,
    timeoutMs?: number,
) {
    return fetchJson(
        `${firecrawlBase()}${path}`,
        {
            method: "POST",
            headers: {
                accept: "application/json",
                ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
                "content-type": "application/json",
            },
            body: JSON.stringify(body),
        },
        deps,
        timeoutMs,
    );
}

export async function firecrawlSearch(
    query: string,
    apiKey: string | null,
    deps: SearchApiDeps,
) {
    const body = await post("/v1/search", apiKey, { query, limit: MAX_SEARCH_RESULTS }, deps);
    return webResults<FirecrawlResult>(body.data, (r) => ({
        title: text(r.title),
        snippet: text(r.description),
    }));
}

export async function firecrawlScrape(
    url: string,
    apiKey: string | null,
    deps: SearchApiDeps,
): Promise<WebPage> {
    const body = await post(
        "/v1/scrape",
        apiKey,
        { url, formats: ["markdown"] },
        deps,
        READ_TIMEOUT_MS,
    );
    const data = (body.data ?? {}) as { markdown?: unknown; metadata?: { title?: unknown } };
    return {
        url,
        title: text(data.metadata?.title) || null,
        text: text(data.markdown).slice(0, MAX_PAGE_CHARS),
    };
}

export const firecrawl: SearchService = {
    maxQueryChars: 400,
    rejectedStatuses: [401, 402, 403],
    search: firecrawlSearch,
    read: firecrawlScrape,
};
