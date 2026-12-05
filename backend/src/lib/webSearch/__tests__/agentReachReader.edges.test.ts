// The page reader runs the real public-address check (with DNS mocked) before
// Agent-Reach or Firecrawl sees a URL, and then routes between them.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
vi.mock("dns/promises", () => ({ default: { lookup: lookupMock } }));

const { guardedFetch, extractPdfTextForModel } = vi.hoisted(() => ({
    guardedFetch: vi.fn(),
    extractPdfTextForModel: vi.fn(),
}));
// Keep the real validateRemoteMcpUrl; only the network fetch is replaced.
vi.mock("../../mcp/client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../mcp/client")>()),
    guardedFetch,
}));
vi.mock("../../pdfText", () => ({ extractPdfTextForModel }));
const reach = vi.hoisted(() => ({ readWithAgentReach: vi.fn() }));
vi.mock("../agentReach", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../agentReach")>()),
    readWithAgentReach: reach.readWithAgentReach,
}));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn(() => null) }));
vi.mock("../../observability/sentry", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reportError,
}));

import { WebPageUnreadableError, readWebPage } from "../pageReader";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const firecrawl = { backend: "firecrawl", apiKey: "key" } as const;
const plain = (body: string) =>
    new Response(body, { headers: { "content-type": "text/plain" } });
function resolvesTo(...addresses: string[]) {
    lookupMock.mockResolvedValue(
        addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("FIRECRAWL_BASE_URL", "");
    resolvesTo("140.82.112.3");
    reach.readWithAgentReach.mockResolvedValue(null);
});

describe("public-address check before Agent-Reach (real validator, DNS mocked)", () => {
    it.each([
        ["10.0.0.5"],
        ["127.0.0.1"],
        ["169.254.169.254"],
        ["192.168.1.10"],
        ["::1"],
        ["fd00::1"],
        ["140.82.112.3", "10.0.0.5"],
    ])("rejects a listed host resolving to %s before Agent-Reach or any fetch", async (...addresses) => {
        resolvesTo(...addresses);

        const error = await readWebPage("https://github.com/o/r", { account: firecrawl }).catch(
            (e: unknown) => e,
        );

        expect(error).toBeInstanceOf(WebPageUnreadableError);
        expect((error as Error).message).toBe("That address is not a public web page.");
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("rejects a listed host that does not resolve, without calling Agent-Reach", async () => {
        lookupMock.mockRejectedValue(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));

        await expect(readWebPage("https://www.youtube.com/watch?v=1")).rejects.toThrow(
            "The page could not be reached.",
        );
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
    });

    it("rejects a listed host with no addresses", async () => {
        lookupMock.mockResolvedValue([]);
        await expect(readWebPage("https://x.com/a")).rejects.toBeInstanceOf(WebPageUnreadableError);
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
    });

    it("hands a public listed host to Agent-Reach with the URL unchanged", async () => {
        reach.readWithAgentReach.mockResolvedValue({
            url: "https://www.youtube.com/watch?v=1&t=2",
            title: "Talk",
            text: "  Transcript  ",
        });

        const page = await readWebPage("https://www.youtube.com/watch?v=1&t=2");

        expect(page).toEqual({
            url: "https://www.youtube.com/watch?v=1&t=2",
            title: "Talk",
            text: "Transcript",
        });
        expect(lookupMock).toHaveBeenCalledWith("www.youtube.com", { all: true, verbatim: true });
        expect(reach.readWithAgentReach.mock.calls[0]![0]).toBe(
            "https://www.youtube.com/watch?v=1&t=2",
        );
    });

    it("does not ask Agent-Reach about a lookalike host", async () => {
        guardedFetch.mockImplementation(async () => plain("direct"));
        await readWebPage("https://youtube.com.evil.example/");
        await readWebPage("https://youtube.com@evil.example/");
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
    });
});

describe("routing between Agent-Reach, Firecrawl and the direct fetch", () => {
    it("prefers Agent-Reach over Firecrawl for a listed host", async () => {
        reach.readWithAgentReach.mockResolvedValue({ url: "u", title: null, text: "reach" });

        await expect(
            readWebPage("https://www.reddit.com/r/law", { account: firecrawl }),
        ).resolves.toMatchObject({ text: "reach" });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("falls to Firecrawl, then the direct fetch, when Agent-Reach reads nothing", async () => {
        fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
        guardedFetch.mockResolvedValue(plain("direct"));

        await expect(
            readWebPage("https://www.reddit.com/r/law", { account: firecrawl }),
        ).resolves.toMatchObject({ text: "direct" });
        expect(reach.readWithAgentReach).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(reportError).toHaveBeenCalledTimes(1);
    });

    it("does not report an Agent-Reach miss to Sentry (it fails silently)", async () => {
        guardedFetch.mockResolvedValue(plain("direct"));
        await readWebPage("https://github.com/o/r");
        expect(reportError).not.toHaveBeenCalled();
    });

    it("an Agent-Reach page that is only whitespace is not readable", async () => {
        reach.readWithAgentReach.mockResolvedValue({ url: "u", title: "t", text: " \n " });
        await expect(readWebPage("https://github.com/o/r")).rejects.toThrow(
            "The page has no readable text.",
        );
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    // After an abort during Agent-Reach (which returns null) the read stops
    // at once; no later stage runs.
    it("after an abort during Agent-Reach, no direct fetch is made", async () => {
        const controller = new AbortController();
        reach.readWithAgentReach.mockImplementation(async () => {
            controller.abort();
            return null;
        });
        guardedFetch.mockImplementation(async (_url: string, init: RequestInit) => {
            init.signal?.throwIfAborted();
            return plain("should not be read");
        });

        await expect(
            readWebPage("https://github.com/o/r", { signal: controller.signal }),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("after an abort during Agent-Reach, Firecrawl's abort is rethrown, not reported", async () => {
        const controller = new AbortController();
        reach.readWithAgentReach.mockImplementation(async () => {
            controller.abort();
            return null;
        });
        fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
            init.signal?.throwIfAborted();
            return new Response("{}");
        });

        await expect(
            readWebPage("https://github.com/o/r", { signal: controller.signal, account: firecrawl }),
        ).rejects.toThrow();
        expect(reportError).not.toHaveBeenCalled();
        expect(guardedFetch).not.toHaveBeenCalled();
    });
});
