// How the page reader routes between Agent-Reach, a search service and a
// direct fetch.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { guardedFetch, validateRemoteMcpUrl, extractPdfTextForModel } = vi.hoisted(() => ({
    guardedFetch: vi.fn(),
    validateRemoteMcpUrl: vi.fn(),
    extractPdfTextForModel: vi.fn(),
}));
vi.mock("../../mcp/client", () => ({ guardedFetch, validateRemoteMcpUrl }));
vi.mock("../../pdfText", () => ({ extractPdfTextForModel }));
const reach = vi.hoisted(() => ({ readWithAgentReach: vi.fn() }));
vi.mock("../agentReach", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../agentReach")>()),
    readWithAgentReach: reach.readWithAgentReach,
}));

import { BlockedDestinationError } from "../../blockedDestination";
import { WebPageUnreadableError, readWebPage } from "../pageReader";

const plain = (body: string) =>
    new Response(body, { headers: { "content-type": "text/plain" } });

beforeEach(() => {
    vi.clearAllMocks();
    validateRemoteMcpUrl.mockResolvedValue(undefined);
});

describe("page reader routing with Agent-Reach", () => {
    it("reads a YouTube page through Agent-Reach, ahead of a direct fetch", async () => {
        reach.readWithAgentReach.mockResolvedValue({
            url: "https://www.youtube.com/watch?v=1",
            title: "Talk",
            text: "Transcript",
        });

        const page = await readWebPage("https://www.youtube.com/watch?v=1");

        expect(page).toMatchObject({ title: "Talk", text: "Transcript" });
        expect(guardedFetch).not.toHaveBeenCalled();
    });

    it("does not ask Agent-Reach about an ordinary site", async () => {
        guardedFetch.mockResolvedValue(plain("normal page"));

        const page = await readWebPage("https://example.com/page");

        expect(page.text).toBe("normal page");
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
    });

    it("falls back to the direct fetch when Agent-Reach cannot read the page", async () => {
        reach.readWithAgentReach.mockResolvedValue(null);
        guardedFetch.mockResolvedValue(plain("direct text"));

        await expect(readWebPage("https://github.com/o/r")).resolves.toMatchObject({
            text: "direct text",
        });
    });

    it("checks the address before Agent-Reach sees it", async () => {
        validateRemoteMcpUrl.mockRejectedValue(new BlockedDestinationError("blocked"));

        await expect(readWebPage("https://github.com/o/r")).rejects.toBeInstanceOf(
            WebPageUnreadableError,
        );
        expect(reach.readWithAgentReach).not.toHaveBeenCalled();
    });
});
