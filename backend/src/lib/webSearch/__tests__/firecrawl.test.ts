import { afterEach, describe, expect, it, vi } from "vitest";

import { firecrawl, firecrawlScrape, firecrawlSearch } from "../firecrawl";
import { SearchApiError } from "../http";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });

const run = (response: Response) => {
    const fetch = vi.fn(async (_url: unknown, _init?: unknown) => response);
    return { fetch, deps: { fetch: fetch as never } };
};

afterEach(() => vi.unstubAllEnvs());

describe("Firecrawl", () => {
    it("searches the hosted API with a bearer key", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(
            json({
                data: [
                    { url: "https://law.test/a", title: " Act A ", description: "About A." },
                    { url: "javascript:alert(1)", title: "Not a page" },
                ],
            }),
        );

        const results = await firecrawlSearch("act a", "key", deps);

        expect(results).toEqual([
            { url: "https://law.test/a", title: "Act A", snippet: "About A." },
        ]);
        const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("https://api.firecrawl.dev/v1/search");
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({ authorization: "Bearer key" });
        expect(init.redirect).toBe("manual");
        expect(JSON.parse(String(init.body))).toEqual({ query: "act a", limit: 10 });
    });

    it("sends no authorization to a self-hosted server without a key", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://firecrawl.local:3002/");
        const { fetch, deps } = run(json({ data: [] }));

        expect(await firecrawlSearch("q", null, deps)).toEqual([]);

        const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("http://firecrawl.local:3002/v1/search");
        expect(init.headers).not.toHaveProperty("authorization");
    });

    it("scrapes a page as markdown", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(
            json({ data: { markdown: " # Act A ", metadata: { title: "Act A" } } }),
        );

        const page = await firecrawlScrape("https://law.test/a", "key", deps);

        expect(page).toEqual({ url: "https://law.test/a", title: "Act A", text: "# Act A" });
        const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("https://api.firecrawl.dev/v1/scrape");
        expect(JSON.parse(String(init.body))).toEqual({
            url: "https://law.test/a",
            formats: ["markdown"],
        });
    });

    it.each([401, 429, 500, 503])("reports HTTP %s as an API error", async (status) => {
        const { deps } = run(json({ error: "raw upstream text" }, status));

        const error = await firecrawlSearch("q", "key", deps).catch((e) => e);

        expect(error).toBeInstanceOf(SearchApiError);
        expect(error.status).toBe(status);
        expect(error.message).not.toContain("raw upstream text");
    });
});

describe("Firecrawl as a page reader", () => {
    it("is the service's read, mapping markdown to page text", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json({ data: { markdown: "# Act", metadata: { title: "Act" } } }));
        await expect(firecrawl.read!("https://law.test/a", "key", deps)).resolves.toEqual({
            url: "https://law.test/a",
            title: "Act",
            text: "# Act",
        });
    });
});
