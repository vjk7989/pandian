import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    verify: vi.fn(),
    opinions: vi.fn(),
    loadActiveVersion: vi.fn(),
}));
vi.mock("../../../../lib/indiankanoon", async (original) => ({
    ...(await original<typeof import("../../../../lib/indiankanoon")>()),
    verifyIndianKanoonCitations: mocks.verify,
    getIndianKanoonCaseOpinions: mocks.opinions,
}));
vi.mock("../../../../lib/documentVersions", async (original) => ({
    ...(await original<typeof import("../../../../lib/documentVersions")>()),
    loadActiveVersion: mocks.loadActiveVersion,
}));

import { runToolCalls } from "../tools/toolDispatcher";
import {
    INDIANKANOON_DOCUMENT_TOOL_NAMES,
    INDIANKANOON_TOOL_NAMES,
} from "../tools/indianKanoonTools";
import type { IndianKanoonTurnState } from "../tools/indianKanoonTurnState";
import type { DocIndex, DocStore, ToolCall } from "../types";

const TOKEN = "ik-SECRET-token-123";
const VERIFY_DOC = INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations;
const COMPARE = INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage;
const SHARED_DOC_ID = "7f1c2a9e-0000-4000-8000-000000000001";

const store = (): DocStore =>
    new Map([
        [
            "doc-0",
            {
                storage_path: "documents/own.txt",
                file_type: "txt",
                filename: "own-brief.txt",
                inline_text: "Relying on (2017) 10 SCC 1.",
            },
        ],
        [
            "doc-1",
            {
                storage_path: "documents/shared.txt",
                file_type: "txt",
                filename: "shared-pleading.txt",
                inline_text: "The shared project pleading relies on AIR 1973 SC 1461.",
            },
        ],
    ]);
const INDEX: DocIndex = {
    "doc-1": { document_id: SHARED_DOC_ID, filename: "shared-pleading.txt" },
};

/** A database handle that records every property read: no new query may be made. */
function recordingDb() {
    const touched: string[] = [];
    const db = new Proxy(
        {},
        {
            get(_target, prop) {
                if (prop === "then") return undefined;
                touched.push(String(prop));
                throw new Error(`unexpected database access: ${String(prop)}`);
            },
        },
    );
    return { db, touched };
}

const link = (id: number, citation: string) => ({
    clusterId: id,
    citation,
    caseName: `Case ${id}`,
    court: "Supreme Court of India",
    dateFiled: "24/08/2017",
    dateFiledIso: "2017-08-24",
    pdfUrl: null,
    url: `https://indiankanoon.org/doc/${id}/`,
});
const okRow = (id: number, citation: string) => ({
    citation,
    status: "ok",
    message: "Verified.",
    clusters: [
        { id, caseName: `Case ${id}`, court: "Supreme Court of India", dateFiled: "2017-08-24" },
    ],
});

async function run(
    calls: { name: string; args: unknown }[],
    opts: {
        docStore?: DocStore;
        docIndex?: DocIndex;
        db?: unknown;
        state?: IndianKanoonTurnState;
    } = {},
) {
    const written: string[] = [];
    const toolCalls: ToolCall[] = calls.map((c, i) => ({
        id: `t${i}`,
        function: { name: c.name, arguments: JSON.stringify(c.args) },
    }));
    const out = await runToolCalls(
        toolCalls,
        opts.docStore ?? store(),
        "user-1",
        (opts.db ?? {}) as never,
        (chunk) => void written.push(chunk),
        undefined,
        undefined,
        opts.docIndex,
        undefined,
        undefined,
        undefined,
        opts.state,
        { indiankanoon: TOKEN, firecrawl: "fc-SECRET" } as never,
    );
    const contents = (out.toolResults as { content: string }[]).map((r) => JSON.parse(r.content));
    return { contents, content: contents[0], written, out };
}

const caseEvents = (written: string[]) =>
    written.filter((w) => w.includes('"type":"case_citation"'));

beforeEach(() => {
    mocks.verify.mockReset();
    mocks.opinions.mockReset();
    mocks.loadActiveVersion.mockReset();
    mocks.loadActiveVersion.mockResolvedValue(null);
});

describe("verify_document_citations: which documents it may read", () => {
    it.each([
        ["an unknown label", "doc-99"],
        ["another user's document id", "0b9e6d1c-1111-4222-8333-444455556666"],
        ["another user's filename", "their-secret-brief.pdf"],
        ["an empty string", ""],
    ])("answers %s with 'not found', no Indian Kanoon call and no database access", async (_label, id) => {
        const { db, touched } = recordingDb();
        const { content, written } = await run(
            [{ name: VERIFY_DOC, args: { document_id: id } }],
            { db, docIndex: INDEX },
        );
        expect(content).toEqual({ error: "Document not found." });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(mocks.loadActiveVersion).not.toHaveBeenCalled();
        expect(touched).toEqual([]);
        expect(written).toEqual([]);
    });

    it.each([
        ["a number", 0],
        ["null", null],
        ["an object", { id: "doc-0" }],
        ["an array", ["doc-0"]],
    ])("answers a document_id that is %s with 'not found'", async (_label, id) => {
        const { content } = await run([{ name: VERIFY_DOC, args: { document_id: id } }]);
        expect(content).toEqual({ error: "Document not found." });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it("answers a missing document_id with 'not found'", async () => {
        const { content } = await run([{ name: VERIFY_DOC, args: {} }]);
        expect(content).toEqual({ error: "Document not found." });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it.each([
        ["its chat label", "doc-1"],
        ["its document id", SHARED_DOC_ID],
        ["its filename", "shared-pleading.txt"],
    ])("checks a shared-project document the user can see, by %s", async (_label, id) => {
        mocks.verify.mockImplementation(async ({ citations }: { citations: string[] }) => ({
            citationLinks: [],
            results: citations.map((c) => ({ citation: c, status: "not_found", message: null, clusters: [] })),
        }));
        const { content } = await run([{ name: VERIFY_DOC, args: { document_id: id } }], {
            docIndex: INDEX,
        });
        expect(content.error).toBeUndefined();
        expect(mocks.verify.mock.calls[0][0].citations).toEqual(["AIR 1973 SC 1461"]);
        expect(content.citations[0].appears_in).toContain("shared project pleading");
    });

    it("reports a document with no citations without calling Indian Kanoon", async () => {
        const docStore: DocStore = new Map([
            [
                "doc-0",
                {
                    storage_path: "documents/plain.txt",
                    file_type: "txt",
                    filename: "plain.txt",
                    inline_text: "",
                },
            ],
        ]);
        const { content, written } = await run(
            [{ name: VERIFY_DOC, args: { document_id: "doc-0" } }],
            { docStore },
        );
        expect(content).toMatchObject({ citations_found: 0, citations: [] });
        expect(mocks.verify).not.toHaveBeenCalled();
        const done = written.find((w) => w.includes('"type":"indiankanoon_verify_citations"'));
        expect(done).toContain('"citation_count":0');
    });
});

describe("verify_document_citations: output hygiene", () => {
    it("keeps the token and raw upstream text out of every output, on success and failure", async () => {
        mocks.verify.mockResolvedValue({
            citationLinks: [link(1, "(2017) 10 SCC 1")],
            results: [okRow(1, "(2017) 10 SCC 1")],
        });
        const ok = await run([{ name: VERIFY_DOC, args: { document_id: "doc-0" } }]);
        expect(mocks.verify.mock.calls[0][0].apiToken).toBe(TOKEN);
        const okJson = JSON.stringify(ok.content);
        expect(okJson).not.toContain(TOKEN);
        expect(okJson).not.toContain("fc-SECRET");
        expect(okJson).not.toContain("dateFiledIso");
        expect(ok.written.join("")).not.toContain(TOKEN);

        mocks.verify.mockRejectedValue(new Error(`401 for token ${TOKEN} <html>bad</html>`));
        const failed = await run([{ name: VERIFY_DOC, args: { document_id: "doc-0" } }]);
        expect(failed.content).toEqual({
            error: "Indian Kanoon is unavailable right now. Try again later.",
        });
        expect(failed.written.join("")).not.toContain(TOKEN);
        expect(failed.written.join("")).not.toContain("<html>");
    });

    it("attaches the case markdown to a matched citation only", async () => {
        mocks.verify.mockResolvedValue({
            citationLinks: [link(1, "(2017) 10 SCC 1")],
            results: [okRow(1, "(2017) 10 SCC 1")],
        });
        const docStore: DocStore = new Map([
            [
                "doc-0",
                {
                    storage_path: "x",
                    file_type: "txt",
                    filename: "x.txt",
                    inline_text: "(2017) 10 SCC 1 and (2018) 1 SCC 2",
                },
            ],
        ]);
        mocks.verify.mockResolvedValue({
            citationLinks: [link(1, "(2017) 10 SCC 1")],
            results: [
                okRow(1, "(2017) 10 SCC 1"),
                { citation: "(2018) 1 SCC 2", status: "not_found", message: null, clusters: [] },
            ],
        });
        const { content } = await run([{ name: VERIFY_DOC, args: { document_id: "doc-0" } }], {
            docStore,
        });
        expect(content.citations[0].match.markdown).toBe("[Case 1, (2017) 10 SCC 1](ik-case-1)");
        expect(content.citations[1].match).toBeUndefined();
    });
});

describe("case events are announced once per turn", () => {
    const sameCase = () => {
        mocks.verify.mockResolvedValue({
            citationLinks: [link(1, "(2017) 10 SCC 1")],
            results: [okRow(1, "(2017) 10 SCC 1")],
        });
    };

    it("announces a case once when both verify tools register it in one batch", async () => {
        sameCase();
        const { contents, written, out } = await run([
            { name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: ["(2017) 10 SCC 1"] } },
            { name: VERIFY_DOC, args: { document_id: "doc-0" } },
        ]);
        expect(contents).toHaveLength(2);
        expect(caseEvents(written)).toHaveLength(1);
        expect(out.caseCitationEvents).toHaveLength(1);
    });

    it("announces a case once when the two tools run in separate steps of the same turn", async () => {
        sameCase();
        const state: IndianKanoonTurnState = { casesByClusterId: new Map() };
        const first = await run(
            [{ name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: ["(2017) 10 SCC 1"] } }],
            { state },
        );
        const second = await run([{ name: VERIFY_DOC, args: { document_id: "doc-0" } }], { state });
        expect(caseEvents([...first.written, ...second.written])).toHaveLength(1);
        expect(
            first.out.caseCitationEvents.length + second.out.caseCitationEvents.length,
        ).toBe(1);
    });

    it("announces a case once when the same document is checked twice in one batch", async () => {
        sameCase();
        const { written } = await run([
            { name: VERIFY_DOC, args: { document_id: "doc-0" } },
            { name: VERIFY_DOC, args: { document_id: "doc-0" } },
        ]);
        expect(caseEvents(written)).toHaveLength(1);
    });
});

describe("compare_passage through the dispatcher: arguments", () => {
    const fetched = {
        caseName: "Puttaswamy",
        court: "Supreme Court of India",
        dateFiled: "2017-08-24",
        opinions: [{ text: "Privacy is a fundamental right." }],
    };

    it("uses case_id when both case_id and citation are given", async () => {
        mocks.opinions.mockResolvedValue(fetched);
        const { content } = await run([
            {
                name: COMPARE,
                args: { case_id: 5, citation: "(2017) 10 SCC 1", passage: "Privacy is a fundamental right." },
            },
        ]);
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(content).toMatchObject({ found: "exact", case: { case_id: 5 } });
    });

    it("asks for a citation or case_id when neither is given", async () => {
        const { content } = await run([{ name: COMPARE, args: { passage: "Privacy." } }]);
        expect(content).toEqual({ error: "Provide a citation or a case_id." });
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it("documents behaviour: a case_id sent as a string is ignored", async () => {
        const { content } = await run([{ name: COMPARE, args: { case_id: "5", passage: "Privacy." } }]);
        expect(content).toEqual({ error: "Provide a citation or a case_id." });
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it.each([
        ["missing", undefined],
        ["empty", ""],
        ["whitespace", "  \n "],
        ["a number", 42],
    ])("rejects a passage that is %s", async (_label, passage) => {
        const { content } = await run([{ name: COMPARE, args: { case_id: 5, passage } }]);
        expect(content).toEqual({ error: "passage is required." });
        expect(mocks.opinions).not.toHaveBeenCalled();
    });

    it("does not fetch the judgment for an ambiguous citation", async () => {
        mocks.verify.mockResolvedValue({
            results: [
                {
                    citation: "(2017) 10 SCC 1",
                    status: "ambiguous",
                    message: "Several.",
                    clusters: [
                        { id: 1, caseName: "A" },
                        { id: 2, caseName: "B" },
                    ],
                },
            ],
        });
        const { content, written } = await run([
            { name: COMPARE, args: { citation: "(2017) 10 SCC 1", passage: "Privacy." } },
        ]);
        expect(mocks.opinions).not.toHaveBeenCalled();
        expect(content).toMatchObject({ comparison: "not_performed", citation_status: "ambiguous" });
        expect(caseEvents(written)).toEqual([]);
    });

    it("says the judgment was truncated when the passage is not in the part read", async () => {
        mocks.opinions.mockResolvedValue({ ...fetched, textTruncated: true });
        const { content } = await run([
            { name: COMPARE, args: { case_id: 5, passage: "Not in this judgment." } },
        ]);
        expect(content.found).toBe("not_found");
        expect(String(content.note)).toMatch(/truncated/);
    });

    it("makes a fetched judgment citable in the turn state", async () => {
        mocks.opinions.mockResolvedValue(fetched);
        const state: IndianKanoonTurnState = { casesByClusterId: new Map() };
        await run([{ name: COMPARE, args: { case_id: 5, passage: "Privacy." } }], { state });
        expect(state.casesByClusterId.has(5)).toBe(true);
    });

    it("keeps the token and raw error text out of a failure", async () => {
        mocks.opinions.mockRejectedValue(new Error(`boom ${TOKEN}`));
        const { content, written } = await run([{ name: COMPARE, args: { case_id: 5, passage: "p" } }]);
        expect(content).toEqual({ error: "Indian Kanoon is unavailable right now. Try again later." });
        expect(JSON.stringify(content) + written.join("")).not.toContain(TOKEN);
    });
});
