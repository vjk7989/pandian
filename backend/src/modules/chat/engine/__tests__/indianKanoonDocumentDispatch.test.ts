import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ verify: vi.fn(), opinions: vi.fn() }));
vi.mock("../../../../lib/indiankanoon", async (original) => ({
    ...(await original<typeof import("../../../../lib/indiankanoon")>()),
    verifyIndianKanoonCitations: mocks.verify,
    getIndianKanoonCaseOpinions: mocks.opinions,
}));

import { IndianKanoonError } from "../../../../lib/indiankanoon";
import { runToolCalls } from "../tools/toolDispatcher";
import {
    INDIANKANOON_DOCUMENT_TOOLS,
    INDIANKANOON_DOCUMENT_TOOL_NAMES,
    INDIANKANOON_SYSTEM_PROMPT,
} from "../tools/indianKanoonTools";
import type { DocStore } from "../types";

const DOC_STORE: DocStore = new Map([
    [
        "doc-0",
        {
            storage_path: "documents/brief.txt",
            file_type: "txt",
            filename: "brief.txt",
            inline_text: "Relying on (2017) 10 SCC 1 and Section 302 IPC.",
        },
    ],
]);

const run = async (name: string, args: unknown, store: DocStore = DOC_STORE) => {
    const written: string[] = [];
    const out = await runToolCalls(
        [{ id: "t1", function: { name, arguments: JSON.stringify(args) } }],
        store,
        "user-1",
        {} as never,
        (chunk) => void written.push(chunk),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { indiankanoon: "secret-token" } as never,
    );
    const content = JSON.parse((out.toolResults as { content: string }[])[0].content);
    return { content, written, out };
};

beforeEach(() => {
    mocks.verify.mockReset();
    mocks.opinions.mockReset();
});

describe("verify_document_citations through the dispatcher", () => {
    it("is advertised and named in the research prompt", () => {
        expect(INDIANKANOON_DOCUMENT_TOOLS.map((t) => t.function.name)).toEqual(
            Object.values(INDIANKANOON_DOCUMENT_TOOL_NAMES),
        );
        for (const name of Object.values(INDIANKANOON_DOCUMENT_TOOL_NAMES)) {
            expect(INDIANKANOON_SYSTEM_PROMPT).toContain(name);
        }
    });

    it("reads an available document, reports, and registers one citable case", async () => {
        mocks.verify.mockResolvedValue({
            citationLinks: [
                {
                    clusterId: 1,
                    citation: "(2017) 10 SCC 1",
                    caseName: "Puttaswamy",
                    court: "Supreme Court of India",
                    dateFiled: "24/08/2017",
                    dateFiledIso: "2017-08-24",
                    pdfUrl: null,
                    url: "https://indiankanoon.org/doc/1/",
                    markdown: "x",
                },
            ],
            results: [
                {
                    citation: "(2017) 10 SCC 1",
                    status: "ok",
                    message: "Verified.",
                    clusters: [
                        {
                            id: 1,
                            caseName: "Puttaswamy",
                            court: "Supreme Court of India",
                            dateFiled: "2017-08-24",
                        },
                    ],
                },
            ],
        });
        const { content, written } = await run(
            INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations,
            { document_id: "doc-0" },
        );
        expect(content.citations[0].match).toMatchObject({
            case_id: 1,
            markdown: "[Puttaswamy, (2017) 10 SCC 1](us-case-1)",
        });
        expect(content.repealed_sections[0]).toMatchObject({ act: "IPC", section: "302" });
        expect(written.filter((w) => w.includes('"type":"case_citation"'))).toHaveLength(1);
        expect(JSON.stringify(content)).not.toContain("secret-token");
    });

    it("refuses a document that is not in the user's store, without calling Indian Kanoon", async () => {
        const { content } = await run(
            INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations,
            { document_id: "someone-elses-doc" },
        );
        expect(content).toEqual({ error: "Document not found." });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("reports an Indian Kanoon failure with fixed text only", async () => {
        mocks.verify.mockRejectedValue(new Error("upstream said secret-token"));
        const { content } = await run(
            INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations,
            { document_id: "doc-0" },
        );
        expect(content.error).toBe("Indian Kanoon is unavailable right now. Try again later.");
        mocks.verify.mockRejectedValue(new IndianKanoonError("rate_limit"));
        const limited = await run(
            INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations,
            { document_id: "doc-0" },
        );
        expect(limited.content.error).toMatch(/rate limit/i);
    });
});

describe("compare_passage through the dispatcher", () => {
    it("compares and uses the user's token", async () => {
        mocks.opinions.mockResolvedValue({
            id: 5,
            caseName: "Puttaswamy",
            court: "Supreme Court of India",
            dateFiled: "2017-08-24",
            opinions: [{ opinionId: 5, text: "Privacy is a fundamental right." }],
        });
        const { content } = await run(INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage, {
            case_id: 5,
            passage: "Privacy is a fundamental right.",
        });
        expect(content).toMatchObject({ found: "exact", case: { case_id: 5 } });
        expect(mocks.opinions.mock.calls[0][0].apiToken).toBe("secret-token");
    });

    it("maps a fetch failure to fixed text", async () => {
        mocks.opinions.mockRejectedValue(new Error("boom secret-token"));
        const { content } = await run(INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage, {
            case_id: 5,
            passage: "p",
        });
        expect(content.error).toBe("Indian Kanoon is unavailable right now. Try again later.");
    });
});
