import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ verify: vi.fn(), opinions: vi.fn() }));
vi.mock("../../../../lib/indiankanoon", async (original) => ({
    ...(await original<typeof import("../../../../lib/indiankanoon")>()),
    verifyIndianKanoonCitations: mocks.verify,
    getIndianKanoonCaseOpinions: mocks.opinions,
}));

import {
    MAX_DOCUMENT_CITATIONS,
    comparePassage,
    verifyDocumentCitations,
} from "./indianKanoonDocumentTools";
import {
    INDIANKANOON_DOCUMENT_TOOLS,
    INDIANKANOON_DOCUMENT_TOOL_NAMES,
} from "./indianKanoonTools";
import { buildSystemPrompt } from "../prompts";

type Input = { citations: string[] };
type Row = Record<string, any>;

const TOKEN = "ik-SECRET-token-123";

/** Every citation the tool sends comes back with the given status. */
function answerAll(status = "not_found") {
    mocks.verify.mockImplementation(async ({ citations }: Input) => ({
        citationLinks: [],
        results: citations.map((c) => ({ citation: c, status, message: null, clusters: [] })),
    }));
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

beforeEach(() => {
    mocks.verify.mockReset();
    mocks.opinions.mockReset();
});

// ---------------------------------------------------------------------------
// verify_document_citations: extraction
// ---------------------------------------------------------------------------

describe("verifyDocumentCitations: extraction edges", () => {
    it("finds a citation split across a line break and shows it on one line", async () => {
        answerAll();
        const { report } = await verifyDocumentCitations({
            text: "The petitioner relies on (2017) 10\nSCC 1 for the point.",
        });
        expect(mocks.verify.mock.calls[0][0].citations).toEqual(["(2017) 10 SCC 1"]);
        const row = (report.citations as Row[])[0];
        expect(row.appears_in).toContain("(2017) 10 SCC 1");
        expect(row.appears_in).not.toMatch(/\n/);
    });

    it("finds a citation written with no-break spaces", async () => {
        answerAll();
        await verifyDocumentCitations({ text: "See (2017) 10 SCC 1." });
        expect(mocks.verify.mock.calls[0][0].citations).toEqual(["(2017) 10 SCC 1"]);
    });

    it("documents behaviour: a reporter hyphenated across a line break is not recognised", async () => {
        const { report } = await verifyDocumentCitations({ text: "See (2017) 10 S-\nCC 1." });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(report.citations_found).toBe(0);
    });

    it("finds a citation surrounded by Devanagari, with or without spaces", async () => {
        answerAll();
        const { report } = await verifyDocumentCitations({
            text: "न्यायालय ने (2017) 10 SCC 1 में कहा। तथा AIR 1973 SC 1461का निर्णय।",
        });
        expect(mocks.verify.mock.calls[0][0].citations).toEqual([
            "(2017) 10 SCC 1",
            "AIR 1973 SC 1461",
        ]);
        for (const row of report.citations as Row[]) {
            expect(LONE_SURROGATE.test(row.appears_in)).toBe(false);
        }
    });

    it("counts one citation written in several forms once, keeping the first sighting", async () => {
        answerAll();
        const text = [
            "First: [2017] 10 SCC 1.",
            "Again: (2017) 10 SCC 1.",
            "Again: 2017 (10) SCC 1.",
            "Again: (2017) 10 S.C.C. 1.",
            "And A.I.R. 1973 S.C. 1461 and AIR 1973 SC 1461.",
        ].join("\n");
        const { report, checked } = await verifyDocumentCitations({ text });
        expect(mocks.verify.mock.calls[0][0].citations).toEqual([
            "(2017) 10 SCC 1",
            "AIR 1973 SC 1461",
        ]);
        expect(checked).toBe(2);
        expect(report.citations_found).toBe(2);
        expect((report.citations as Row[])[0].appears_in).toContain("First: [2017] 10 SCC 1");
    });

    it("checks exactly 100 distinct citations with no cap note", async () => {
        answerAll();
        const text = Array.from(
            { length: MAX_DOCUMENT_CITATIONS },
            (_, i) => `(2017) 10 SCC ${i + 1}`,
        ).join("; ");
        const { report, checked } = await verifyDocumentCitations({ text });
        expect(MAX_DOCUMENT_CITATIONS).toBe(100);
        expect(mocks.verify.mock.calls[0][0].citations).toHaveLength(100);
        expect(checked).toBe(100);
        expect(report.citations_found).toBe(100);
        expect(report.note).toBeUndefined();
    });

    it("checks only 100 of 101 distinct citations and says so", async () => {
        answerAll();
        const text = Array.from({ length: 101 }, (_, i) => `(2017) 10 SCC ${i + 1}`).join("; ");
        const { report, checked } = await verifyDocumentCitations({ text });
        expect(mocks.verify).toHaveBeenCalledTimes(1);
        expect(mocks.verify.mock.calls[0][0].citations).toHaveLength(100);
        expect(mocks.verify.mock.calls[0][0].citations).not.toContain("(2017) 10 SCC 101");
        expect(checked).toBe(100);
        expect(report.citations_found).toBe(101);
        expect(String(report.note)).toContain("first 100 of 101");
    });

    it("treats an empty or whitespace-only document as having nothing to check", async () => {
        for (const text of ["", "   \n\t "]) {
            const { report, checked } = await verifyDocumentCitations({ text });
            expect(checked).toBe(0);
            expect(report).toMatchObject({ citations_found: 0, citations: [], repealed_sections: [] });
        }
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("handles a 2 MB document in reasonable time and still caps the Indian Kanoon call", async () => {
        answerAll();
        const filler = "यह एक लंबा अनुच्छेद है। The parties agree as follows, without any case law. ".repeat(14);
        const parts: string[] = [];
        let size = 0;
        let i = 0;
        while (size < 2 * 1024 * 1024) {
            const chunk = `${filler} See (2019) 4 SCC ${i + 1} and Section ${300 + (i % 50)} IPC.\n`;
            parts.push(chunk);
            size += chunk.length;
            i += 1;
        }
        const text = parts.join("");
        expect(text.length).toBeGreaterThanOrEqual(2 * 1024 * 1024);
        const started = performance.now();
        const { report, checked } = await verifyDocumentCitations({ text });
        const elapsed = performance.now() - started;
        expect(elapsed).toBeLessThan(5_000);
        expect(checked).toBe(MAX_DOCUMENT_CITATIONS);
        expect(mocks.verify.mock.calls[0][0].citations).toHaveLength(MAX_DOCUMENT_CITATIONS);
        expect(report.citations_found).toBe(i);
        expect((report.repealed_sections as unknown[]).length).toBeLessThanOrEqual(50);
        expect(String(report.repealed_sections_note)).toContain(`of ${i}`);
        expect(JSON.stringify(report).length).toBeLessThan(200_000);
    }, 20_000);
});

// ---------------------------------------------------------------------------
// verify_document_citations: repealed sections
// ---------------------------------------------------------------------------

describe("verifyDocumentCitations: repealed sections", () => {
    it.each([
        ["S. 302 IPC", "IPC", "302", "BNS", "103(1)"],
        ["u/s 302 I.P.C.", "IPC", "302", "BNS", "103(1)"],
        ["Section 420 of the Indian Penal Code", "IPC", "420", "BNS", "318(4)"],
        ["Sec. 154 CrPC", "CrPC", "154", "BNSS", "173"],
        ["Section 65B Evidence Act", "IEA", "65B", "BSA", "63"],
    ])("flags %s with its new equivalent", async (phrase, act, section, toAct, toSection) => {
        const { report } = await verifyDocumentCitations({
            text: `The accused was charged ${phrase} on the same day.`,
        });
        expect(report.repealed_sections).toEqual([
            expect.objectContaining({
                act,
                section,
                replacement: expect.objectContaining({ act: toAct, section: toSection }),
            }),
        ]);
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it.each([
        "The file runs to 302 pages.",
        "Section 302 of the Companies Act applies.",
        "Section 103 BNS now governs murder.",
        "Section 173 BNSS and Section 63 BSA.",
    ])("does not flag %s", async (text) => {
        const { report } = await verifyDocumentCitations({ text });
        expect(report.repealed_sections).toEqual([]);
    });

    it("flags an old-code section with no known equivalent, with a null replacement", async () => {
        const { report } = await verifyDocumentCitations({ text: "Section 9999 IPC." });
        expect(report.repealed_sections).toEqual([
            expect.objectContaining({ act: "IPC", section: "9999", replacement: null }),
        ]);
    });

    it("documents behaviour: each mention is listed, repeats are not merged", async () => {
        const { report } = await verifyDocumentCitations({
            text: "Section 302 IPC. Later, again, Section 302 IPC.",
        });
        expect((report.repealed_sections as unknown[]).length).toBe(2);
    });

    it("lists 50 repealed references without a note, and 50 of 51 with one", async () => {
        const fifty = Array.from({ length: 50 }, () => "Section 302 IPC").join(". ");
        const at = await verifyDocumentCitations({ text: fifty });
        expect((at.report.repealed_sections as unknown[]).length).toBe(50);
        expect(at.report.repealed_sections_note).toBeUndefined();

        const over = await verifyDocumentCitations({ text: `${fifty}. Section 302 IPC.` });
        expect((over.report.repealed_sections as unknown[]).length).toBe(50);
        expect(String(over.report.repealed_sections_note)).toContain("first 50 of 51");
    });
});

// ---------------------------------------------------------------------------
// verify_document_citations: per-citation report
// ---------------------------------------------------------------------------

describe("verifyDocumentCitations: report rows", () => {
    const cluster = (id: number) => ({
        id,
        caseName: `Case ${id}`,
        court: "Supreme Court of India",
        dateFiled: "2017-08-24",
    });

    it("gives a match only for ok or web_match with exactly one judgment", async () => {
        const text = [
            "(2017) 10 SCC 1",
            "(2017) 10 SCC 2",
            "(2017) 10 SCC 3",
            "(2017) 10 SCC 4",
            "(2017) 10 SCC 5",
        ].join("; ");
        mocks.verify.mockImplementation(async ({ citations }: Input) => ({
            citationLinks: [],
            results: [
                { citation: citations[0], status: "ok", message: null, clusters: [cluster(1)] },
                { citation: citations[1], status: "web_match", message: null, clusters: [cluster(2)] },
                {
                    citation: citations[2],
                    status: "web_match",
                    message: null,
                    clusters: [cluster(3), cluster(30)],
                },
                {
                    citation: citations[3],
                    status: "ambiguous",
                    message: "Several.",
                    clusters: [cluster(4), cluster(40)],
                },
                { citation: citations[4], status: "ok", message: null, clusters: [] },
            ],
        }));
        const { report, matched } = await verifyDocumentCitations({ text });
        const rows = report.citations as Row[];
        expect(matched).toBe(2);
        expect(rows[0].match).toEqual({
            case_id: 1,
            title: "Case 1",
            court: "Supreme Court of India",
            date: "24/08/2017",
        });
        expect(rows[1].match).toMatchObject({ case_id: 2, date: "24/08/2017" });
        expect(rows[2].match).toBeUndefined();
        expect(rows[3].match).toBeUndefined();
        expect(rows[3].candidates).toEqual([
            { case_id: 4, title: "Case 4" },
            { case_id: 40, title: "Case 40" },
        ]);
        expect(rows[4].match).toBeUndefined();
        expect(rows.map((r) => r.status)).toEqual([
            "ok",
            "web_match",
            "web_match",
            "ambiguous",
            "ok",
        ]);
    });

    it("reports a citation the client returned no row for as not_found, never as matched", async () => {
        mocks.verify.mockResolvedValue({ citationLinks: [], results: [] });
        const { report, matched } = await verifyDocumentCitations({ text: "(2017) 10 SCC 1" });
        expect(matched).toBe(0);
        expect((report.citations as Row[])[0]).toMatchObject({ status: "not_found" });
        expect((report.citations as Row[])[0].match).toBeUndefined();
    });

    it("keeps a missing or unparseable date as given rather than inventing one", async () => {
        mocks.verify.mockResolvedValue({
            citationLinks: [],
            results: [
                {
                    citation: "(2017) 10 SCC 1",
                    status: "ok",
                    message: null,
                    clusters: [{ id: 1, caseName: "A", court: null, dateFiled: null }],
                },
            ],
        });
        const { report } = await verifyDocumentCitations({ text: "(2017) 10 SCC 1" });
        expect((report.citations as Row[])[0].match).toEqual({
            case_id: 1,
            title: "A",
            court: null,
            date: null,
        });
    });

    it("never cuts a surrogate pair at the start of the snippet", async () => {
        answerAll();
        // 41 emoji = 82 UTF-16 units; the citation starts at 83, so the
        // 80-unit window would begin inside the second emoji.
        const text = `${"😀".repeat(41)} (2017) 10 SCC 1 ${"😀".repeat(60)}`;
        const { report } = await verifyDocumentCitations({ text });
        const snippet = (report.citations as Row[])[0].appears_in as string;
        expect(snippet).toContain("(2017) 10 SCC 1");
        expect(snippet.length).toBeLessThanOrEqual(200);
        expect(LONE_SURROGATE.test(snippet)).toBe(false);
    });

    it("never cuts a surrogate pair at the end of the snippet", async () => {
        answerAll();
        // The emoji start at offset 19 (high surrogates on odd offsets) and the
        // window ends at 3 + 15 + 80 = 98, just after a high surrogate.
        const text = `ab (2017) 10 SCC 1 ${"😀".repeat(60)}`;
        const { report } = await verifyDocumentCitations({ text });
        const snippet = (report.citations as Row[])[0].appears_in as string;
        expect(snippet).toContain("(2017) 10 SCC 1");
        expect(LONE_SURROGATE.test(snippet)).toBe(false);
    });

    it("keeps the snippet within 200 characters and includes the citation even with long, space-padded citations", async () => {
        answerAll();
        const padded = `(2017)${" ".repeat(150)}10 SCC 1`;
        const text = `${"क".repeat(300)}${padded}${"ख".repeat(300)}`;
        const { report } = await verifyDocumentCitations({ text });
        const snippet = (report.citations as Row[])[0].appears_in as string;
        expect(snippet.length).toBeLessThanOrEqual(200);
        expect(snippet).toContain("(2017) 10 SCC 1");
    });

    it("produces a JSON-safe report that carries neither the token nor markup", async () => {
        mocks.verify.mockImplementation(async ({ citations }: Input) => ({
            citationLinks: [{ clusterId: 1, url: "https://indiankanoon.org/doc/1/" }],
            source: "api",
            results: [
                {
                    citation: citations[0],
                    status: "ok",
                    message: "Verified.",
                    clusters: [cluster(1)],
                },
            ],
        }));
        const { report } = await verifyDocumentCitations({
            text: "Relying on (2017) 10 SCC 1 and Section 302 IPC.",
            apiToken: TOKEN,
            firecrawlKey: "fc-SECRET",
        });
        const json = JSON.stringify(report);
        expect(JSON.parse(json)).toEqual(report);
        expect(json).not.toContain(TOKEN);
        expect(json).not.toContain("fc-SECRET");
        expect(json).not.toMatch(/<\/?[a-z][^>]*>/i);
    });
});

// ---------------------------------------------------------------------------
// compare_passage
// ---------------------------------------------------------------------------

describe("comparePassage edges", () => {
    const judgment =
        "The Court held that privacy is a fundamental right.\nIt is ‘intrinsic’ to life and liberty under Article 21. The State must justify any intrusion.";
    const fetched = (extra: Record<string, unknown> = {}) => ({
        caseName: "Puttaswamy",
        court: "Supreme Court of India",
        dateFiled: "2017-08-24",
        opinions: [{ text: judgment }],
        ...extra,
    });
    const okRow = (id: number) => ({
        citation: "(2017) 10 SCC 1",
        status: "ok",
        message: null,
        clusters: [{ id, caseName: "Puttaswamy", court: null, dateFiled: null }],
    });

    it("reports a passage with a line break where the judgment has a space as close", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "The Court held\nthat privacy is a fundamental right.",
        });
        expect(result.found).toBe("close");
        expect(result.excerpt).toBe("The Court held that privacy is a fundamental right.");
        const { start_char, end_char } = result.position as { start_char: number; end_char: number };
        expect(judgment.slice(start_char, end_char)).toBe(result.excerpt);
    });

    it("matches straight single quotes against the judgment's curly ones", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "It is 'intrinsic' to life and liberty",
        });
        expect(result.found).toBe("close");
        expect(result.excerpt).toContain("‘intrinsic’");
    });

    it("reports the exact judgment excerpt and a position consistent with the text", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const passage = "The State must justify any intrusion.";
        const { result } = await comparePassage({ caseId: 5, passage });
        expect(result.found).toBe("exact");
        const { start_char, end_char } = result.position as { start_char: number; end_char: number };
        expect(judgment.slice(start_char, end_char)).toBe(passage);
        expect(result.note).toBeUndefined();
    });

    it("documents behaviour: an ellipsis in the middle matches the parts on each side, without a position", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "The Court held that privacy … under Article 21.",
        });
        expect(["exact", "close"]).toContain(result.found);
        expect(String(result.excerpt)).toContain("...");
        expect(result.position).toBeUndefined();
    });

    it("does not find an ellipsis passage when one side is not in the judgment", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "The Court held that privacy … is not a right at all.",
        });
        expect(result.found).toBe("not_found");
        expect(result.excerpt).toBeUndefined();
    });

    it("does not report fragments quoted in the reverse of the judgment's order as found", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: "under Article 21 … The Court held that privacy",
        });
        expect(result.found).toBe("not_found");
    });

    it("does not find a passage longer than the judgment", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 5,
            passage: `${judgment} And further, the Court added a great deal more.`,
        });
        expect(result.found).toBe("not_found");
        expect(result.excerpt).toBeUndefined();
        expect(result.position).toBeUndefined();
    });

    it("does not claim a match for a very long passage whose tail is not in the judgment", async () => {
        const words = Array.from({ length: 1_200 }, (_, i) => `word${i}`).join(" ");
        mocks.opinions.mockResolvedValue(fetched({ opinions: [{ text: words }] }));
        expect(words.length).toBeGreaterThan(5_000);
        const passage = `${words} THIS SENTENCE IS NOT IN THE JUDGMENT.`;
        const { result } = await comparePassage({ caseId: 5, passage });
        expect(result.found).toBe("not_found");
    });

    it("reports not_found for a judgment with no text", async () => {
        mocks.opinions.mockResolvedValue(fetched({ opinions: [] }));
        const { result } = await comparePassage({ caseId: 5, passage: "privacy" });
        expect(result.found).toBe("not_found");
        expect(result.excerpt).toBeUndefined();
    });

    it("says the judgment was truncated only when the passage was not found", async () => {
        mocks.opinions.mockResolvedValue(fetched({ textTruncated: true }));
        const missing = await comparePassage({ caseId: 5, passage: "absent words" });
        expect(missing.result.found).toBe("not_found");
        expect(String(missing.result.note)).toMatch(/truncated/);
        expect(String(missing.result.note)).toContain("Do not say it is in the judgment");

        const present = await comparePassage({ caseId: 5, passage: "Article 21." });
        expect(present.result.found).toBe("exact");
        expect(String(present.result.note ?? "")).not.toMatch(/truncated/);
    });

    it.each(["", "   ", "\n\t "])("rejects an empty passage %j before any call", async (passage) => {
        const { result } = await comparePassage({ caseId: 5, citation: "(2017) 10 SCC 1", passage });
        expect(result).toEqual({ error: "passage is required." });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it("uses case_id when both a case_id and a citation are given, without verifying the citation", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            caseId: 7,
            citation: "(2017) 10 SCC 1",
            passage: "Article 21.",
        });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(mocks.opinions.mock.calls[0][0]).toMatchObject({ clusterId: 7 });
        expect(result.case).toMatchObject({ case_id: 7 });
    });

    it.each([
        ["zero", 0],
        ["negative", -4],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
    ])("treats a %s case_id as absent", async (_label, caseId) => {
        const alone = await comparePassage({ caseId, passage: "p" });
        expect(alone.result).toEqual({ error: "Provide a citation or a case_id." });
        expect(mocks.opinions).not.toHaveBeenCalled();

        mocks.verify.mockResolvedValue({ results: [okRow(9)] });
        mocks.opinions.mockResolvedValue(fetched());
        await comparePassage({ caseId, citation: "(2017) 10 SCC 1", passage: "Article 21." });
        expect(mocks.verify).toHaveBeenCalledTimes(1);
        expect(mocks.opinions.mock.calls[0][0]).toMatchObject({ clusterId: 9 });
    });

    it("documents behaviour: a fractional case_id is rounded down", async () => {
        mocks.opinions.mockResolvedValue(fetched());
        await comparePassage({ caseId: 7.9, passage: "Article 21." });
        expect(mocks.opinions.mock.calls[0][0]).toMatchObject({ clusterId: 7 });
    });

    it("treats a whitespace-only citation as absent", async () => {
        const { result } = await comparePassage({ citation: "   ", passage: "p" });
        expect(result).toEqual({ error: "Provide a citation or a case_id." });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("does not fetch for a single web_match: only an ok match resolves", async () => {
        mocks.verify.mockResolvedValue({
            results: [{ ...okRow(3), status: "web_match", message: "Found on the web." }],
        });
        const { result } = await comparePassage({ citation: "(2017) 10 SCC 1", passage: "p" });
        expect(mocks.opinions).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            found: "not_found",
            comparison: "not_performed",
            citation_status: "web_match",
        });
        expect(result.excerpt).toBeUndefined();
    });

    it("does not fetch for an ok row with more than one judgment", async () => {
        mocks.verify.mockResolvedValue({
            results: [{ ...okRow(3), clusters: [okRow(3).clusters[0], { id: 4, caseName: "B" }] }],
        });
        const { result } = await comparePassage({ citation: "(2017) 10 SCC 1", passage: "p" });
        expect(mocks.opinions).not.toHaveBeenCalled();
        expect(result.comparison).toBe("not_performed");
    });

    it("does not fetch when verification returns no row or an error", async () => {
        mocks.verify.mockResolvedValue({ results: [] });
        const none = await comparePassage({ citation: "(2017) 10 SCC 1", passage: "p" });
        expect(none.result).toMatchObject({ comparison: "not_performed", citation_status: "not_found" });

        mocks.verify.mockResolvedValue({ error: "Provide at least one citation." });
        const failed = await comparePassage({ citation: "(2017) 10 SCC 1", passage: "p" });
        expect(failed.result).toEqual({ error: "Provide at least one citation." });
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it("passes the token to Indian Kanoon but never into the result", async () => {
        mocks.verify.mockResolvedValue({ results: [okRow(5)] });
        mocks.opinions.mockResolvedValue(fetched());
        const { result } = await comparePassage({
            citation: "(2017) 10 SCC 1",
            passage: "Article 21.",
            apiToken: TOKEN,
        });
        expect(mocks.verify.mock.calls[0][0].apiToken).toBe(TOKEN);
        expect(mocks.opinions.mock.calls[0][0].apiToken).toBe(TOKEN);
        const json = JSON.stringify(result);
        expect(JSON.parse(json)).toEqual(result);
        expect(json).not.toContain(TOKEN);
        expect(json).not.toMatch(/<\/?[a-z][^>]*>/i);
    });
});

// ---------------------------------------------------------------------------
// Offered only with the research tools
// ---------------------------------------------------------------------------

describe("document tools are offered only with the research tools", () => {
    it("names both tools in the research prompt and not in the prompt without research", () => {
        const withResearch = buildSystemPrompt(true);
        const without = buildSystemPrompt(false);
        for (const name of Object.values(INDIANKANOON_DOCUMENT_TOOL_NAMES)) {
            expect(withResearch).toContain(name);
            expect(without).not.toContain(name);
        }
    });

    it("adds the schemas to the stream only inside the includeResearchTools branch", () => {
        const source = readFileSync(resolve(__dirname, "../streaming.ts"), "utf8");
        const uses = source.match(/INDIANKANOON_DOCUMENT_TOOLS/g) ?? [];
        // One import, one use.
        expect(uses).toHaveLength(2);
        expect(source).toMatch(
            /includeResearchTools\s*\?\s*\[\s*\.\.\.INDIANKANOON_TOOLS,\s*\.\.\.INDIANKANOON_DOCUMENT_TOOLS\s*\]\s*:\s*\[\]/,
        );
    });

    it("describes document_id as required and the passage as required", () => {
        const byName = new Map(
            INDIANKANOON_DOCUMENT_TOOLS.map((t) => [t.function.name, t.function.parameters]),
        );
        expect(byName.get("verify_document_citations")?.required).toEqual(["document_id"]);
        expect(byName.get("compare_passage")?.required).toEqual(["passage"]);
    });
});
