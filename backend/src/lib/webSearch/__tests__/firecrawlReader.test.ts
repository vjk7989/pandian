// The page reader hands a page to Firecrawl only after its own public-address
// check, and falls back to a direct fetch when Firecrawl cannot read it.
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

import { BlockedDestinationError } from "../../blockedDestination";
import { WebPageUnreadableError, readWebPage } from "../pageReader";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const account = { backend: "firecrawl", apiKey: "key" } as const;

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("FIRECRAWL_BASE_URL", "");
    validateRemoteMcpUrl.mockResolvedValue(undefined);
});

describe("reading a page through Firecrawl", () => {
    it("uses Firecrawl's markdown when it is the configured service", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ data: { markdown: "# Act A", metadata: { title: "Act A" } } })),
        );

        const page = await readWebPage("https://law.test/a", { account });

        expect(page).toEqual({ url: "https://law.test/a", title: "Act A", text: "# Act A" });
        expect(String(fetchMock.mock.calls[0]![0])).toBe("https://api.firecrawl.dev/v1/scrape");
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("checks the address before calling Firecrawl, and never calls it for a private one", async () => {
        validateRemoteMcpUrl.mockRejectedValue(new BlockedDestinationError("blocked"));

        await expect(readWebPage("http://10.0.0.1/admin", { account })).rejects.toBeInstanceOf(
            WebPageUnreadableError,
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("falls back to a direct fetch, and reports the failure, when Firecrawl errors", async () => {
        fetchMock.mockResolvedValue(new Response("{}", { status: 429 }));
        guardedFetch.mockResolvedValue(
            new Response("plain text page", { headers: { "content-type": "text/plain" } }),
        );

        const page = await readWebPage("https://law.test/a", { account });

        expect(page.text).toBe("plain text page");
        expect(reportError).toHaveBeenCalledTimes(1);
    });

    it("falls back when Firecrawl returns no text", async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { markdown: "" } })));
        guardedFetch.mockResolvedValue(
            new Response("direct", { headers: { "content-type": "text/plain" } }),
        );

        await expect(readWebPage("https://law.test/a", { account })).resolves.toMatchObject({
            text: "direct",
        });
    });
});
