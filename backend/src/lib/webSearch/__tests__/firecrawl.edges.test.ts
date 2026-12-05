import { afterEach, describe, expect, it, vi } from "vitest";

import { firecrawl, firecrawlScrape, firecrawlSearch, firecrawlSelfHosted } from "../firecrawl";
import { SearchApiError } from "../http";
import { webSearchAccountFor, webSearchPlanFor } from "../plan";
import { createWebSearch } from "../search";
import { SEARCH_SERVICES } from "../services";
import { DEFAULT_WEB_SEARCH_SETTINGS, WEB_SEARCH_BACKENDS } from "../settings";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });

const raw = (body: string, status = 200, contentType = "text/html") =>
    new Response(body, { status, headers: { "content-type": contentType } });

const run = (response: Response | (() => Promise<Response>)) => {
    const fetch = vi.fn(async (_url: unknown, _init?: unknown) =>
        typeof response === "function" ? response() : response,
    );
    return { fetch, deps: { fetch: fetch as never } };
};

function harness(responses: Array<Response | Error>) {
    const fetch = vi.fn(async (_url: unknown, _init?: unknown) => {
        const next = responses.shift()!;
        if (next instanceof Error) throw next;
        return next;
    });
    const search = createWebSearch({
        fetch: fetch as never,
        now: () => 0,
        sleep: async () => {},
    });
    return { search, fetch };
}

const account = { account: { backend: "firecrawl", apiKey: "fc-key" } } as const;
const SECRET = "raw upstream secret text sk-live-123";

afterEach(() => vi.unstubAllEnvs());

describe("Firecrawl registration (AC1)", () => {
    it("is a keyed web-search backend next to brave and tavily", () => {
        expect(WEB_SEARCH_BACKENDS).toEqual(
            expect.arrayContaining(["brave", "tavily", "deepseek", "firecrawl"]),
        );
        expect(SEARCH_SERVICES.firecrawl).toBe(firecrawl);
        expect(firecrawl.search).toBe(firecrawlSearch);
        expect(firecrawl.maxQueryChars).toBeGreaterThan(0);
    });
});

describe("Firecrawl base URL (AC2)", () => {
    it.each([
        ["unset", undefined, "https://api.firecrawl.dev/v1/search"],
        ["empty", "", "https://api.firecrawl.dev/v1/search"],
        ["whitespace only", "   \t ", "https://api.firecrawl.dev/v1/search"],
        ["one trailing slash", "http://fc.local:3002/", "http://fc.local:3002/v1/search"],
        ["many trailing slashes", "http://fc.local:3002///", "http://fc.local:3002/v1/search"],
        ["surrounding whitespace", "  http://fc.local:3002/  ", "http://fc.local:3002/v1/search"],
        ["a path prefix", "http://fc.local:3002/fc", "http://fc.local:3002/fc/v1/search"],
        ["a path prefix with slash", "https://proxy.test/api/fc/", "https://proxy.test/api/fc/v1/search"],
    ])("with FIRECRAWL_BASE_URL %s searches %s", async (_label, base, expected) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", base ?? "");
        if (base === undefined) delete process.env.FIRECRAWL_BASE_URL;
        const { fetch, deps } = run(json({ data: [] }));

        await firecrawlSearch("q", "key", deps);

        expect(fetch.mock.calls[0][0]).toBe(expected);
    });

    it("keeps the path prefix for scrape too", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://fc.local:3002/fc/");
        const { fetch, deps } = run(json({ data: { markdown: "x" } }));

        await firecrawlScrape("https://law.test/a", null, deps);

        expect(fetch.mock.calls[0][0]).toBe("http://fc.local:3002/fc/v1/scrape");
    });

    it.each([
        ["", false],
        ["   ", false],
        ["http://fc.local:3002", true],
    ])("treats FIRECRAWL_BASE_URL=%j as self-hosted: %s", (base, expected) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", base);
        expect(firecrawlSelfHosted()).toBe(expected);
    });

    it("a whitespace-only base URL is hosted, so it still needs a key", () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "   ");
        const settings = { ...DEFAULT_WEB_SEARCH_SETTINGS, enabled: true, other: "firecrawl" } as const;

        expect(webSearchPlanFor(settings, "gemini-3.8-flash", {})).toBeNull();
        expect(webSearchAccountFor("firecrawl", {})).toBeNull();
        expect(webSearchAccountFor("firecrawl", { firecrawl: null })).toBeNull();
    });

    it("a self-hosted base does not make other keyed backends keyless", () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://fc.local:3002");
        expect(webSearchAccountFor("brave", {})).toBeNull();
        expect(webSearchAccountFor("tavily", {})).toBeNull();
        expect(webSearchAccountFor("deepseek", {})).toBeNull();
    });

    it("self-hosted with a saved key sends it as a bearer token", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://fc.local:3002");
        const { fetch, deps } = run(json({ data: [] }));

        await firecrawlSearch("q", "self-key", deps);

        const [, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(init.headers).toMatchObject({ authorization: "Bearer self-key" });
    });

    it("an empty-string key (self-hosted, keyless) sends no Authorization header", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://fc.local:3002");
        const fetch = vi.fn(async (_url: unknown, _init?: unknown) => json({ data: [] }));
        const deps = { fetch: fetch as never };

        await firecrawlSearch("q", "", deps);
        await firecrawlScrape("https://law.test/a", "", deps);

        for (const call of fetch.mock.calls) {
            const headers = (call[1] as RequestInit).headers as Record<string, string>;
            expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain(
                "authorization",
            );
        }
    });

    it("never follows a redirect, so a key cannot be forwarded to another origin", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(
            new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
        );

        const error = await firecrawlSearch("q", "key", deps).catch((e) => e);

        expect((fetch.mock.calls[0][1] as RequestInit).redirect).toBe("manual");
        expect(error).toBeInstanceOf(SearchApiError);
        expect(error.status).toBe(302);
    });
});

describe("Firecrawl search request (AC1)", () => {
    it("posts JSON with accept/content-type headers", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(json({ data: [] }));

        await firecrawlSearch("q", "key", deps);

        const [, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({
            accept: "application/json",
            "content-type": "application/json",
        });
    });

    it("sends a query exactly at maxQueryChars unchanged", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const query = "a".repeat(firecrawl.maxQueryChars);
        const { search, fetch } = harness([json({ data: [] })]);

        await search(query, account);

        const body = JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body));
        expect(body.query).toBe(query);
        expect(body.query).toHaveLength(firecrawl.maxQueryChars);
    });

    it("cuts a query one over maxQueryChars to the limit", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const query = "b".repeat(firecrawl.maxQueryChars) + "c";
        const { search, fetch } = harness([json({ data: [] })]);

        await search(query, account);

        const body = JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body));
        expect(body.query).toBe("b".repeat(firecrawl.maxQueryChars));
    });

    it("sends an empty query as is", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(json({ data: [] }));

        await firecrawlSearch("", "key", deps);

        expect(JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body))).toEqual({
            query: "",
            limit: 10,
        });
    });
});

describe("Firecrawl search response shapes", () => {
    it.each([
        ["an empty data list", { data: [] }],
        ["no data field", { success: true }],
        ["data null", { data: null }],
        ["data an object", { data: { url: "https://law.test/a" } }],
        ["data a string", { data: "https://law.test/a" }],
        ["an empty object", {}],
        ["a top-level array", [{ url: "https://law.test/a" }]],
    ])("returns no results for %s", async (_label, body) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json(body));

        await expect(firecrawlSearch("q", "key", deps)).resolves.toEqual([]);
    });

    it("keeps entries with a missing title or description, as empty strings", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(
            json({
                data: [
                    { url: "https://law.test/a" },
                    { url: "http://law.test/b", title: 42, description: { html: "<b>" } },
                    { url: " https://law.test/c ", title: null, description: " C. " },
                ],
            }),
        );

        await expect(firecrawlSearch("q", "key", deps)).resolves.toEqual([
            { url: "https://law.test/a", title: "", snippet: "" },
            { url: "http://law.test/b", title: "", snippet: "" },
            { url: "https://law.test/c", title: "", snippet: "C." },
        ]);
    });

    it.each([
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "file:///etc/passwd",
        "file://C:/Windows/win.ini",
        "C:\\Windows\\win.ini",
        "data:text/html,<script>alert(1)</script>",
        "ftp://law.test/a",
        "//law.test/a",
        "/relative/path",
        "",
        "   ",
    ])("drops a result whose url is %j", async (url) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(
            json({ data: [{ url, title: "Bad" }, { url: "https://law.test/ok", title: "Ok" }] }),
        );

        await expect(firecrawlSearch("q", "key", deps)).resolves.toEqual([
            { url: "https://law.test/ok", title: "Ok", snippet: "" },
        ]);
    });

    it.each([
        ["a number", 7],
        ["an object", { href: "https://law.test/a" }],
        ["missing", undefined],
    ])("drops a result whose url is %s", async (_label, url) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json({ data: [{ url, title: "x" }] }));

        await expect(firecrawlSearch("q", "key", deps)).resolves.toEqual([]);
    });

    // Defect: results.ts webResults reads `result.url` on every entry, so a
    // null entry in `data` throws a TypeError instead of being skipped. Flip
    // to a plain `it` once fixed.
    it("skips a null entry in data instead of failing the whole search", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json({ data: [null, { url: "https://law.test/a", title: "A" }] }));

        await expect(firecrawlSearch("q", "key", deps)).resolves.toEqual([
            { url: "https://law.test/a", title: "A", snippet: "" },
        ]);
    });

    it.each([
        ["malformed JSON", raw("{\"data\": [", 200, "application/json")],
        ["a non-JSON 200 body", raw(`<html>${SECRET}</html>`)],
        ["an empty 200 body", raw("", 200, "application/json")],
    ])("fails without leaking upstream text on %s", async (_label, response) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { search } = harness([response]);

        const error = await search("q", account).catch((e) => e);

        expect(error).toMatchObject({ code: "failed", kind: "web_search.failed" });
        expect(error.message).not.toContain(SECRET);
        expect(error.message).not.toContain("html");
    });

    it("fails (not crashes with a raw TypeError to users) on a JSON null body", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { search } = harness([raw("null", 200, "application/json")]);

        await expect(search("q", account)).rejects.toMatchObject({ code: "failed" });
    });
});

describe("Firecrawl errors (AC3)", () => {
    it.each([
        [401, "rejected"],
        [402, "rejected"],
        [403, "rejected"],
        [400, "failed"],
        [404, "failed"],
        [408, "failed"],
        [429, "failed"],
        [500, "failed"],
        [502, "failed"],
        [503, "failed"],
        [504, "failed"],
    ] as const)("maps HTTP %s to %s without the upstream body", async (status, code) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { search } = harness([json({ error: SECRET, details: SECRET }, status)]);

        const error = await search("q", account).catch((e) => e);

        expect(error).toMatchObject({
            code,
            kind: `web_search.${code}`,
            cause: { kind: "web_search.api_error", status },
        });
        expect(error.message).not.toContain(SECRET);
        expect(error.cause.message).not.toContain(SECRET);
        expect(JSON.stringify(error)).not.toContain(SECRET);
    });

    it("rejected statuses are exactly 401, 402 and 403", () => {
        expect([...firecrawl.rejectedStatuses].sort()).toEqual([401, 402, 403]);
    });

    it("cancels the error response body instead of reading it", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const response = json({ error: SECRET }, 500);
        const { deps } = run(response);

        await firecrawlSearch("q", "key", deps).catch(() => undefined);

        expect(response.bodyUsed).toBe(true);
    });

    it("reports a network error as failed without its text in the message", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { search } = harness([new TypeError(`fetch failed: ${SECRET}`)]);

        const error = await search("q", account).catch((e) => e);

        expect(error).toMatchObject({ code: "failed", kind: "web_search.failed" });
        expect(error.message).not.toContain(SECRET);
    });

    it("reports a timeout abort (no caller signal) as failed", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { search } = harness([new DOMException("The operation timed out.", "TimeoutError")]);

        await expect(search("q", account)).rejects.toMatchObject({ code: "failed" });
    });

    it("passes the caller's abort signal through to fetch", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const controller = new AbortController();
        const { fetch, deps } = run(json({ data: [] }));

        await firecrawlSearch("q", "key", { ...deps, signal: controller.signal });

        const signal = (fetch.mock.calls[0][1] as RequestInit).signal!;
        expect(signal.aborted).toBe(false);
        controller.abort();
        expect(signal.aborted).toBe(true);
    });

    it("rethrows the abort as is when the caller aborted", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const controller = new AbortController();
        const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
            controller.abort();
            throw init!.signal!.reason;
        });
        const search = createWebSearch({ fetch: fetch as never, now: () => 0, sleep: async () => {} });

        const error = await search("q", { ...account, signal: controller.signal }).catch((e) => e);

        expect(error).not.toHaveProperty("code", "failed");
        expect(error.name).toBe("AbortError");
    });
});

describe("Firecrawl scrape", () => {
    it.each([
        ["no data", {}],
        ["data null", { data: null }],
        ["no markdown", { data: { metadata: { title: "T" } } }],
        ["markdown not a string", { data: { markdown: 5, metadata: null } }],
    ])("returns empty text for %s", async (_label, body) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json(body));

        const page = await firecrawlScrape("https://law.test/a", "key", deps);

        expect(page.url).toBe("https://law.test/a");
        expect(page.text).toBe("");
    });

    it("uses a null title when metadata has none or a blank one", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json({ data: { markdown: "x", metadata: { title: "  " } } }));

        await expect(firecrawlScrape("https://law.test/a", "key", deps)).resolves.toEqual({
            url: "https://law.test/a",
            title: null,
            text: "x",
        });
    });

    it.each([401, 402, 403, 429, 500])("throws a typed API error on HTTP %s", async (status) => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { deps } = run(json({ error: SECRET }, status));

        const error = await firecrawlScrape("https://law.test/a", "key", deps).catch((e) => e);

        expect(error).toBeInstanceOf(SearchApiError);
        expect(error.status).toBe(status);
        expect(error.message).not.toContain(SECRET);
    });

    it("sends the bearer key on the hosted API", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "");
        const { fetch, deps } = run(json({ data: { markdown: "x" } }));

        await firecrawlScrape("https://law.test/a", "key", deps);

        const [, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({ authorization: "Bearer key" });
        expect(init.redirect).toBe("manual");
    });
});
