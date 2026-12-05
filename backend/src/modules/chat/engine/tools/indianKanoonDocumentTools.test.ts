import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ verify: vi.fn(), opinions: vi.fn() }));
vi.mock("../../../../lib/indiankanoon", async (original) => ({
    ...(await original<typeof import("../../../../lib/indiankanoon")>()),
    verifyIndianKanoonCitations: mocks.verify,
    getIndianKanoonCaseOpinions: mocks.opinions,
}));

import { IndianKanoonError } from "../../../../lib/indiankanoon";
import {
    MAX_DOCUMENT_CITATIONS,
    comparePassage,
    verifyDocumentCitations,
} from "./indianKanoonDocumentTools";

type Input = { citations: string[] };
const okRow = (citation: string, id: number) => ({
    citation,
    status: "ok",
    message: "Verified on Indian Kanoon. Read the judgment before relying on it.",
    clusters: [
        { id, caseName: `Case ${id}`, court: "Supreme Court of India", dateFiled: "2017-08-24" },
    ],
});
const link = (id: number) => ({ clusterId: id, url: `https://indiankanoon.org/doc/${id}/` });

beforeEach(() => {
    mocks.verify.mockReset();
    mocks.opinions.mockReset();
});

describe("verifyDocumentCitations", () => {
    const text = [
        "The petitioner relies on Puttaswamy (2017) 10 SCC 1 and",
        "Kesavananda Bharati, AIR 1973 SC 1461, also 2023 INSC 123.",
        "The accused is charged under Section 302 IPC.",
        "See again (2017) 10 SCC 1.",
    ].join("\n");

    it("reports each distinct citation with its match, context and the repealed section", async () => {
        mocks.verify.mockImplementation(async ({ citations }: Input) => ({
            citationLinks: [link(1)],
            results: [
                okRow(citations[0], 1),
                { citation: citations[1], status: "not_found", message: "No match.", clusters: [] },
                {
                    citation: citations[2],
                    status: "ambiguous",
                    message: "Several.",
                    clusters: [
                        { id: 8, caseName: "A" },
                        { id: 9, caseName: "B" },
                    ],
                },
            ],
        }));
        const { report, citationLinks, checked, matched } = await verifyDocumentCitations({
            text,
            apiToken: "tok",
        });
        expect(mocks.verify.mock.calls[0][0].citations).toEqual([
            "(2017) 10 SCC 1",
            "AIR 1973 SC 1461",
            "2023 INSC 123",
        ]);
        expect(mocks.verify.mock.calls[0][0].apiToken).toBe("tok");
        expect(checked).toBe(3);
        expect(matched).toBe(1);
        expect(citationLinks).toHaveLength(1);
        const citations = report.citations as Record<string, any>[];
        expect(citations[0]).toMatchObject({
            citation: "(2017) 10 SCC 1",
            status: "ok",
            match: { case_id: 1, title: "Case 1", court: "Supreme Court of India", date: "24/08/2017" },
        });
        expect(citations[0].appears_in).toContain("Puttaswamy");
        expect(citations[0].appears_in.length).toBeLessThanOrEqual(200);
        expect(citations[1]).toMatchObject({ status: "not_found" });
        expect(citations[1].match).toBeUndefined();
        expect(citations[2].candidates).toEqual([
            { case_id: 8, title: "A" },
            { case_id: 9, title: "B" },
        ]);
        expect(report.repealed_sections).toEqual([
            expect.objectContaining({
                act: "IPC",
                section: "302",
                replacement: expect.objectContaining({ act: "BNS", section: "103(1)" }),
            }),
        ]);
        expect(JSON.stringify(report)).not.toContain("tok");
    });

    it("gives a clear empty report, and makes no Indian Kanoon call, when there are no citations", async () => {
        const { report, checked } = await verifyDocumentCitations({
            text: "A plain agreement with no case law.",
        });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(checked).toBe(0);
        expect(report).toMatchObject({ citations_found: 0, citations: [] });
        expect(String(report.note)).toContain("No Indian case citations");
    });

    it("still flags repealed sections when the document has no case citations", async () => {
        const { report } = await verifyDocumentCitations({
            text: "Offence under Section 438 CrPC.",
        });
        expect((report.repealed_sections as unknown[]).length).toBe(1);
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("caps the citations checked and says so", async () => {
        const many = Array.from(
            { length: MAX_DOCUMENT_CITATIONS + 5 },
            (_, i) => `(2017) 10 SCC ${i + 1}`,
        ).join("; ");
        mocks.verify.mockImplementation(async ({ citations }: Input) => ({
            citationLinks: [],
            results: citations.map((c) => ({
                citation: c,
                status: "not_found",
                message: null,
                clusters: [],
            })),
        }));
        const { report, checked } = await verifyDocumentCitations({ text: many });
        expect(mocks.verify.mock.calls[0][0].citations).toHaveLength(MAX_DOCUMENT_CITATIONS);
        expect(checked).toBe(MAX_DOCUMENT_CITATIONS);
        expect(report.citations_found).toBe(MAX_DOCUMENT_CITATIONS + 5);
        expect(String(report.note)).toContain(
            `first ${MAX_DOCUMENT_CITATIONS} of ${MAX_DOCUMENT_CITATIONS + 5}`,
        );
    });

    it("lets an Indian Kanoon failure through as its typed error", async () => {
        mocks.verify.mockRejectedValue(new IndianKanoonError("rate_limit"));
        await expect(verifyDocumentCitations({ text: "(2017) 10 SCC 1" })).rejects.toBeInstanceOf(
            IndianKanoonError,
        );
    });
});

describe("comparePassage", () => {
    const judgment =
        "The Court held that   privacy is a fundamental right.\n\nIt is “intrinsic to life” and liberty under Article 21.";
    const fetched = (extra: Record<string, unknown> = {}) => ({
        id: 5,
        caseName: "Puttaswamy",
        court: "Supreme Court of India",
        dateFiled: "2017-08-24",
        opinions: [{ text: judgment }],
        ...extra,
    });

    it("finds an exact passage by case id, with its position", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "Article 21.",
            apiToken: "t",
        });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            found: "exact",
            case: { case_id: 5, title: "Puttaswamy", date: "24/08/2017" },
            excerpt: "Article 21.",
        });
        expect(result.position).toBeDefined();
    });

    it.each([
        ["whitespace", "held that privacy is a fundamental right"],
        ["case", "THE COURT HELD THAT PRIVACY"],
        ["curly versus straight quotes", 'It is "intrinsic to life" and liberty'],
    ])(
        "reports a near match for %s as close, with the judgment's own words",
        async (_label, passage) => {
            mocks.opinions.mockResolvedValue(fetched());
            const { result } = await comparePassage({ caseId: 5, passage, apiToken: "t" });
            expect(result.found).toBe("close");
            expect(typeof result.excerpt).toBe("string");
            expect(String(result.note)).toContain("Quote the excerpt");
        },
    );

    it("says not_found rather than claim a match", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "The right to privacy does not exist.",
            apiToken: "t",
        });
        expect(result.found).toBe("not_found");
        expect(result.excerpt).toBeUndefined();
        expect(String(result.note)).toContain("Do not say it is in the judgment");
    });

    it("warns when only part of a long judgment was read", async () => {
        mocks.opinions.mockResolvedValue(fetched({ textTruncated: true }));
        const { result } = await comparePassage({
            caseId: 5,
            passage: "absent words here",
            apiToken: "t",
        });
        expect(String(result.note)).toContain("truncated");
    });

    it("resolves a citation that verifies to exactly one judgment", async () => {
        mocks.verify.mockResolvedValue({ results: [okRow("(2017) 10 SCC 1", 5)] });
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            citation: "(2017) 10 SCC 1",
            passage: "held that privacy is a fundamental right",
            apiToken: "t",
        });
        expect(mocks.opinions.mock.calls[0][0]).toMatchObject({ clusterId: 5 });
        expect(result.found).toBe("close");
    });

    it("does not compare when the citation is ambiguous or unknown", async () => {
        mocks.verify.mockResolvedValue({
            results: [
                {
                    citation: "x",
                    status: "ambiguous",
                    message: "Several.",
                    clusters: [
                        { id: 1, caseName: "A" },
                        { id: 2, caseName: "B" },
                    ],
                },
            ],
        });
        const ambiguous = await comparePassage({
            citation: "(2017) 10 SCC 1",
            passage: "p",
            apiToken: "t",
        });
        expect(ambiguous.result).toMatchObject({
            found: "not_found",
            comparison: "not_performed",
            citation_status: "ambiguous",
            candidates: [
                { case_id: 1, title: "A" },
                { case_id: 2, title: "B" },
            ],
        });
        mocks.verify.mockResolvedValue({
            results: [{ citation: "x", status: "not_found", message: "None.", clusters: [] }],
        });
        const missing = await comparePassage({
            citation: "(2017) 10 SCC 1",
            passage: "p",
            apiToken: "t",
        });
        expect(missing.result).toMatchObject({
            comparison: "not_performed",
            citation_status: "not_found",
        });
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it("needs a passage and a citation or case id", async () => {
        expect((await comparePassage({ caseId: 5, passage: "  " })).result).toEqual({
            error: "passage is required.",
        });
        expect((await comparePassage({ passage: "p" })).result).toEqual({
            error: "Provide a citation or a case_id.",
        });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("lets a judgment fetch failure through as the typed error", async () => {
        mocks.opinions.mockRejectedValue(new IndianKanoonError("unavailable"));
        await expect(
            comparePassage({ caseId: 5, passage: "p", apiToken: "t" }),
        ).rejects.toBeInstanceOf(IndianKanoonError);
    });
});

describe("client error handling", () => {
    it("surfaces a client error instead of marking every citation not_found", async () => {
        mocks.verify.mockResolvedValue({ error: "Provide at least one citation." });
        await expect(
            verifyDocumentCitations({ text: "(2017) 10 SCC 1" }),
        ).rejects.toThrow("Indian Kanoon citation check failed.");
    });

    it("rejects a passage over the limit instead of comparing a prefix", async () => {
        const { result } = await comparePassage({ caseId: 5, passage: "x".repeat(5_001) });
        expect(result).toMatchObject({ found: "not_found", comparison: "not_performed" });
        expect(String(result.error)).toContain("too long");
        expect(mocks.opinions).not.toHaveBeenCalled();
    });
});
