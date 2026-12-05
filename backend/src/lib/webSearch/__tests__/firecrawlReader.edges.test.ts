// Edge cases for reading a page through Firecrawl scrape: self-hosted with no
// key, what the markdown carries, the text cap, failure statuses and aborts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { guardedFetch, validateRemoteMcpUrl, extractPdfTextForModel } = vi.hoisted(() => ({
    guardedFetch: vi.fn(),
    validateRemoteMcpUrl: vi.fn(),
    extractPdfTextForModel: vi.fn(),
}));
vi.mock("../../mcp/client", () => ({ guardedFetch, validateRemoteMcpUrl }));
vi.mock("../../pdfText", () => ({ extractPdfTextForModel }));
vi.mock("../agentReach", () => ({
    agentReachHandles: () => false,
    readWithAgentReach: vi.fn(),
}));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn(() => null) }));
vi.mock("../../observability/sentry", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reportError,
}));

import { readWebPage } from "../pageReader";
import type { WebSearchAccount } from "../types";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const PAGE_CAP = 2 * 1024 * 1024;
const URL_ = "https://law.test/a";
const cloud = { backend: "firecrawl", apiKey: "fc-key" } as const;
const selfHosted = { backend: "firecrawl", apiKey: "" } as const;
const scraped = (markdown: unknown, title?: unknown) =>
    new Response(JSON.stringify({ success: true, data: { markdown, metadata: { title } } }));
const plain = (body: string) =>
    new Response(body, { headers: { "content-type": "text/plain" } });
const headersOf = (call: unknown[]) =>
    new Headers((call[1] as RequestInit).headers as HeadersInit);

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("FIRECRAWL_BASE_URL", "");
    validateRemoteMcpUrl.mockResolvedValue(undefined);
});

describe("Firecrawl configuration", () => {
    it("self-hosted with no key posts to the base URL and sends no Authorization", async () => {
        vi.stubEnv("FIRECRAWL_BASE_URL", "http://fc.local:3002//");
        fetchMock.mockResolvedValue(scraped("# Self hosted", "T"));

        const page = await readWebPage(URL_, { account: selfHosted });

        expect(page).toEqual({ url: URL_, title: "T", text: "# Self hosted" });
        const call = fetchMock.mock.calls[0]!;
        expect(String(call[0])).toBe("http://fc.local:3002/v1/scrape");
        expect(headersOf(call).has("authorization")).toBe(false);
        expect((call[1] as RequestInit).method).toBe("POST");
        expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
            url: URL_,
            formats: ["markdown"],
        });
    });

    it("the cloud service gets the saved key as a Bearer token", async () => {
        fetchMock.mockResolvedValue(scraped("# Cloud"));
        await readWebPage(URL_, { account: cloud });
        expect(headersOf(fetchMock.mock.calls[0]!).get("authorization")).toBe("Bearer fc-key");
    });

    it("does not call any reader service for a keyless account", async () => {
        guardedFetch.mockResolvedValue(plain("direct"));
        const keyless = { backend: "duckduckgo", apiKey: null } as WebSearchAccount;
        await expect(readWebPage(URL_, { account: keyless })).resolves.toMatchObject({
            text: "direct",
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does not call Firecrawl with no account at all", async () => {
        guardedFetch.mockResolvedValue(plain("direct"));
        await readWebPage(URL_);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("runs the address check before Firecrawl, once per read", async () => {
        fetchMock.mockResolvedValue(scraped("ok"));
        await readWebPage(URL_, { account: cloud });
        expect(validateRemoteMcpUrl).toHaveBeenCalledTimes(1);
        expect(validateRemoteMcpUrl.mock.invocationCallOrder[0]).toBeLessThan(
            fetchMock.mock.invocationCallOrder[0]!,
        );
    });
});

describe("what Firecrawl's markdown becomes", () => {
    // Documented: Firecrawl's markdown is used as page text as is. The direct
    // reader's HTML extraction (Defuddle) does not run on it, so markup that
    // Firecrawl leaves in the markdown reaches the model as text.
    it("passes embedded <script> markup through as text", async () => {
        const markdown = "# Act\n<script>alert('x')</script>\nSection 1";
        fetchMock.mockResolvedValue(scraped(markdown, "Act"));

        const page = await readWebPage(URL_, { account: cloud });

        expect(page.text).toBe(markdown);
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("holds the text to the reader's 2M-character cap", async () => {
        fetchMock.mockResolvedValue(scraped("a".repeat(PAGE_CAP + 10)));
        const page = await readWebPage(URL_, { account: cloud });
        expect(page.text).toHaveLength(PAGE_CAP);
    });

    it("keeps text of exactly the cap intact", async () => {
        fetchMock.mockResolvedValue(scraped("b".repeat(PAGE_CAP)));
        const page = await readWebPage(URL_, { account: cloud });
        expect(page.text).toHaveLength(PAGE_CAP);
    });

    it("keeps Hindi and ₹ text intact", async () => {
        fetchMock.mockResolvedValue(scraped("धारा 420 — ₹5,000", "कानून"));
        await expect(readWebPage(URL_, { account: cloud })).resolves.toEqual({
            url: URL_,
            title: "कानून",
            text: "धारा 420 — ₹5,000",
        });
    });

    it("returns a null title when metadata has none", async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { markdown: "x" } })));
        await expect(readWebPage(URL_, { account: cloud })).resolves.toMatchObject({
            title: null,
        });
    });

    it.each([
        ["whitespace-only markdown", scraped("   \n ")],
        ["non-string markdown", scraped(42)],
        ["no data", new Response(JSON.stringify({ success: false }))],
    ])("falls back to the direct fetch on %s", async (_label, response) => {
        fetchMock.mockResolvedValue(response);
        guardedFetch.mockResolvedValue(plain("direct"));
        await expect(readWebPage(URL_, { account: cloud })).resolves.toMatchObject({
            text: "direct",
        });
    });
});

describe("Firecrawl failures fall back to the direct fetch", () => {
    it.each([401, 402, 403, 408, 429, 500, 502, 503, 504])(
        "falls back on HTTP %i and reports it once",
        async (status) => {
            fetchMock.mockResolvedValue(new Response("{}", { status }));
            guardedFetch.mockResolvedValue(plain("direct"));

            await expect(readWebPage(URL_, { account: cloud })).resolves.toMatchObject({
                text: "direct",
            });
            expect(reportError).toHaveBeenCalledTimes(1);
        },
    );

    it("falls back on a network error", async () => {
        fetchMock.mockRejectedValue(new TypeError("fetch failed"));
        guardedFetch.mockResolvedValue(plain("direct"));
        await expect(readWebPage(URL_, { account: cloud })).resolves.toMatchObject({
            text: "direct",
        });
        expect(reportError).toHaveBeenCalledTimes(1);
    });

    it("falls back on a body that is not JSON", async () => {
        fetchMock.mockResolvedValue(new Response("<html>gateway</html>"));
        guardedFetch.mockResolvedValue(plain("direct"));
        await expect(readWebPage(URL_, { account: cloud })).resolves.toMatchObject({
            text: "direct",
        });
    });

    it("does not leak the key or the URL into the reported error", async () => {
        fetchMock.mockResolvedValue(new Response("{}", { status: 401 }));
        guardedFetch.mockResolvedValue(plain("direct"));
        await readWebPage(URL_, { account: cloud });
        const reported = JSON.stringify(reportError.mock.calls);
        expect(reported).not.toContain("fc-key");
        expect(reported).not.toContain("law.test");
    });

    it("an abort during Firecrawl ends the read without a fallback or a report", async () => {
        const controller = new AbortController();
        fetchMock.mockImplementation(
            (_url: string, init: RequestInit) =>
                new Promise((_resolve, reject) => {
                    init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
                }),
        );

        const done = readWebPage(URL_, { account: cloud, signal: controller.signal });
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        controller.abort();

        await expect(done).rejects.toMatchObject({ name: "AbortError" });
        expect(guardedFetch).not.toHaveBeenCalled();
        expect(reportError).not.toHaveBeenCalled();
    });
});
