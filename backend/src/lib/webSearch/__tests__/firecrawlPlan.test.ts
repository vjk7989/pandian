import { afterEach, describe, expect, it, vi } from "vitest";

import { webSearchAccountFor, webSearchPlanFor } from "../plan";
import { createWebSearch } from "../search";
import { DEFAULT_WEB_SEARCH_SETTINGS } from "../settings";

const settings = { ...DEFAULT_WEB_SEARCH_SETTINGS, enabled: true, other: "firecrawl" } as const;
const plan = (keys: Record<string, string | null>) =>
    webSearchPlanFor(settings, "gemini-3.8-flash", keys);

afterEach(() => vi.unstubAllEnvs());

describe("Firecrawl without a saved key", () => {
    it("is usable when FIRECRAWL_BASE_URL is set, and searches without Authorization", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://firecrawl.local:3002");

        expect(plan({})).toBe("firecrawl");
        const account = webSearchAccountFor("firecrawl", {});
        expect(account).toEqual({ backend: "firecrawl", apiKey: "" });

        const fetch = vi.fn(
            async (_url: unknown, _init?: unknown) =>
                new Response(JSON.stringify({ data: [{ url: "https://law.test/a", title: "A" }] })),
        );
        const search = createWebSearch({ fetch: fetch as never, now: () => 0, sleep: async () => {} });
        await search("q", { account });

        const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("http://firecrawl.local:3002/v1/search");
        expect(init.headers).not.toHaveProperty("authorization");
    });

    it("still sends a saved key to a self-hosted server", () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://firecrawl.local:3002");

        expect(webSearchAccountFor("firecrawl", { firecrawl: "k" })).toEqual({
            backend: "firecrawl",
            apiKey: "k",
        });
    });

    it("needs a key on the hosted API, like brave and tavily", () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");

        expect(plan({})).toBeNull();
        expect(webSearchAccountFor("firecrawl", {})).toBeNull();
        expect(plan({ firecrawl: "k" })).toBe("firecrawl");
    });
});
