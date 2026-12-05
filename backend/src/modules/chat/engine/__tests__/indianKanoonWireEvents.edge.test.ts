import { beforeEach, describe, expect, it, vi } from "vitest";

// Edge cases for C4: what the dispatcher writes to the chat stream and to the
// model for Indian Kanoon search, verify and compare_passage. The real client
// runs; only guardedFetch and the Firecrawl search are mocked.
const mocks = vi.hoisted(() => ({
    guardedFetch: vi.fn(),
    firecrawlSearch: vi.fn(),
    firecrawlSelfHosted: vi.fn(() => false),
}));
vi.mock("../../../../lib/mcp/client", async (original) => ({
    ...(await original<typeof import("../../../../lib/mcp/client")>()),
    guardedFetch: mocks.guardedFetch,
}));
vi.mock("../../../../lib/webSearch/firecrawl", async (original) => ({
    ...(await original<typeof import("../../../../lib/webSearch/firecrawl")>()),
    firecrawlSearch: mocks.firecrawlSearch,
    firecrawlSelfHosted: mocks.firecrawlSelfHosted,
}));

import { runToolCalls } from "../tools/toolDispatcher";
import {
    INDIANKANOON_DOCUMENT_TOOL_NAMES,
    INDIANKANOON_TOOL_NAMES,
} from "../tools/indianKanoonTools";
import type { IndianKanoonTurnState } from "../tools/indianKanoonTurnState";

const TOKEN = "ik-sekret-token-c4c4c4";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

type Event = Record<string, unknown> & { type: string };
type Call = { name: string; args: unknown };

async function dispatch(calls: Call[]) {
    const written: string[] = [];
    const state: IndianKanoonTurnState = { casesByClusterId: new Map() };
    const out = await runToolCalls(
        calls.map((c, i) => ({
            id: `t${i}`,
            function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
        new Map(),
        "user-1",
        {} as never,
        (chunk) => void written.push(chunk),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        state,
        { indiankanoon: TOKEN } as never,
    );
    const contents = (out.toolResults as { content: string }[]).map((r) => r.content);
    const events = written
        .filter((w) => w.startsWith("data: "))
        .map((w) => JSON.parse(w.slice(6)) as Event);
    return { events, contents, everything: written.join("") + contents.join("") };
}

const OK = "(2017) 10 SCC 1";
const AMBIG = "AIR 1973 SC 1461";
const NOTFOUND = "2023 INSC 123";
const INVALID = "Puttaswamy v Union of India";

let searchDocs: unknown[] = [];

beforeEach(() => {
    mocks.guardedFetch.mockReset();
    mocks.firecrawlSearch.mockReset();
    mocks.firecrawlSearch.mockResolvedValue([]);
    mocks.firecrawlSelfHosted.mockReturnValue(false);
    searchDocs = [];
    mocks.guardedFetch.mockImplementation(async (url: string) => {
        const parsed = new URL(url);
        const doc = /\/doc\/(\d+)\/$/.exec(parsed.pathname);
        if (doc) {
            return json({
                tid: Number(doc[1]),
                title: "K.S. Puttaswamy v Union of India",
                docsource: "Supreme Court of India",
                publishdate: "2017-08-24",
                doc: "<p>Privacy is a fundamental right under Article 21.</p>",
            });
        }
        const input = parsed.searchParams.get("formInput") ?? "";
        if (input.includes("2017") && input.includes("SCC")) {
            return json({
                docs: [
                    {
                        tid: 11,
                        title: "K.S. Puttaswamy v Union of India",
                        citation: OK,
                        docsource: "Supreme Court of India",
                        publishdate: "2017-08-24",
                    },
                ],
            });
        }
        if (input.includes("1973")) {
            return json({
                docs: [
                    { tid: 21, title: "Kesavananda Bharati", citation: AMBIG },
                    { tid: 22, title: "Kesavananda Bharati (II)", citation: AMBIG },
                ],
            });
        }
        if (input.includes("privacy")) return json({ docs: searchDocs });
        return json({ docs: [] });
    });
});

const search = () =>
    dispatch([{ name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy" } }]);

const searchResults = (events: Event[]) =>
    (events.find((e) => e.type === "indiankanoon_search_case_law")?.results ?? []) as {
        cluster_id: number;
        case_name: string | null;
        court: string | null;
        date: string | null;
        citation_count: number | null;
        url: string;
    }[];

describe("search results on the wire", () => {
    it.each([
        ["zero", 0],
        ["negative", -5],
        ["fractional", 1.5],
        ["huge", 1e21],
        ["a numeric string", "7"],
        ["non-numeric", "abc"],
        ["null", null],
    ])("never emits a broken judgment link for a %s tid", async (_label, tid) => {
        searchDocs = [{ tid, title: "Odd" }, { tid: 5, title: "Fine" }];
        const { events, everything } = await search();
        const results = searchResults(events);
        for (const row of results) {
            expect(Number.isSafeInteger(row.cluster_id) && row.cluster_id > 0).toBe(true);
            expect(row.url).toMatch(/^https:\/\/indiankanoon\.org\/doc\/[1-9]\d*\/$/);
        }
        expect(results.map((r) => r.cluster_id)).toContain(5);
        expect(everything).not.toMatch(/\/doc\/(NaN|undefined|null|0|-\d|\d+\.\d|\d+e\+?\d)/);
    });

    it("sends missing court, date and count as null, never as text", async () => {
        searchDocs = [{ tid: 5 }];
        const { events } = await search();
        expect(searchResults(events)).toEqual([
            {
                cluster_id: 5,
                case_name: null,
                court: null,
                date: null,
                citation_count: null,
                url: "https://indiankanoon.org/doc/5/",
            },
        ]);
    });

    it("sends the date day-first, the court and the count", async () => {
        searchDocs = [
            { tid: 5, title: "A v B", docsource: "Delhi High Court", publishdate: "2019-03-04", numcites: 0 },
        ];
        const { events } = await search();
        expect(searchResults(events)[0]).toMatchObject({
            court: "Delhi High Court",
            date: "04/03/2019",
            citation_count: 0,
        });
    });

    it("strips HTML from a title before it reaches the chat", async () => {
        searchDocs = [{ tid: 5, title: "<b>State</b> v. <script>x()</script>Mohan" }];
        const { events } = await search();
        expect(searchResults(events)[0].case_name ?? "").not.toMatch(/<\/?(b|script)/);
    });

    it("keeps a Devanagari title intact", async () => {
        const title = "राज्य बनाम मोहन लाल";
        searchDocs = [{ tid: 5, title }];
        const { events } = await search();
        expect(searchResults(events)[0].case_name).toBe(title);
    });
});

describe("case links the model is given", () => {
    it("are ik-case links only, across search, verify and compare", async () => {
        searchDocs = [{ tid: 5, title: "Fine" }];
        const { everything, contents } = await dispatch([
            { name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy" } },
            { name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: [OK, AMBIG, NOTFOUND, INVALID] } },
            { name: INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage, args: { case_id: 11, passage: "Privacy is a fundamental right" } },
        ]);
        expect(everything).not.toMatch(/us-case-/);
        const verify = JSON.parse(contents[1]) as { citationLinks: { markdown: string }[] };
        expect(verify.citationLinks.map((l) => l.markdown)).toEqual([
            "[K.S. Puttaswamy v Union of India, (2017) 10 SCC 1](ik-case-11)",
        ]);
        for (const m of everything.matchAll(/\]\(((?:ik|us)-case-[^)]*)\)/g)) {
            expect(m[1]).toMatch(/^ik-case-[1-9]\d*$/);
        }
    });

    it("carry no bulk-data field anywhere", async () => {
        searchDocs = [{ tid: 5, title: "Fine" }];
        const { everything } = await dispatch([
            { name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy" } },
            { name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: [OK] } },
        ]);
        expect(everything).not.toMatch(/bulkData|bulk_data|indianKanoonBulkData/);
    });
});

describe("verify results on the wire", () => {
    it("gives a matched row its judgment and link, and the others neither", async () => {
        const { events } = await dispatch([
            { name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: [OK, AMBIG, NOTFOUND, INVALID] } },
        ]);
        const done = events.find((e) => e.type === "indiankanoon_verify_citations") as unknown as {
            results: Record<string, unknown>[];
        };
        const byStatus = new Map(done.results.map((r) => [r.status, r]));
        expect(byStatus.get("ok")).toEqual({
            citation: OK,
            status: "ok",
            case_name: "K.S. Puttaswamy v Union of India",
            court: "Supreme Court of India",
            date: "24/08/2017",
            url: "https://indiankanoon.org/doc/11/",
        });
        for (const status of ["ambiguous", "not_found", "invalid"]) {
            const row = byStatus.get(status);
            expect(row, status).toBeDefined();
            expect(row).not.toHaveProperty("url");
            expect(row).not.toHaveProperty("case_name");
        }
    });
});

describe("compare_passage on the wire", () => {
    const compare = (args: unknown) =>
        dispatch([{ name: INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage, args }]);
    const compared = (events: Event[]) =>
        events.find((e) => e.type === "indiankanoon_compare_passage");

    it("announces the start, then the match with a day-first date and the excerpt", async () => {
        const { events } = await compare({ case_id: 11, passage: "Privacy is a fundamental right" });
        expect(events.map((e) => e.type)).toContain("indiankanoon_compare_passage_start");
        expect(compared(events)).toMatchObject({
            found: "exact",
            case_name: "K.S. Puttaswamy v Union of India",
            court: "Supreme Court of India",
            date: "24/08/2017",
        });
        expect(String(compared(events)?.excerpt)).toMatch(/Privacy is a fundamental right/);
    });

    it("sends no found value when the comparison was not performed", async () => {
        const { events } = await compare({ citation: AMBIG, passage: "Basic structure." });
        const event = compared(events);
        expect(event).toBeDefined();
        expect(event).not.toHaveProperty("found");
        expect(event).not.toHaveProperty("excerpt");
        expect(typeof event?.message).toBe("string");
        expect(event).not.toHaveProperty("error");
    });

    it("sends no excerpt when the passage is not in the judgment", async () => {
        const { events } = await compare({ case_id: 11, passage: "Something the court never said." });
        expect(compared(events)).toMatchObject({ found: "not_found" });
        expect(compared(events)).not.toHaveProperty("excerpt");
    });

    it("sends only the fixed error text, without a match, for a passage that is too long", async () => {
        const { events, everything } = await compare({ case_id: 11, passage: "x".repeat(5001) });
        const event = compared(events);
        expect(event).toEqual({
            type: "indiankanoon_compare_passage",
            error: "passage is too long; compare at most 5000 characters.",
        });
        expect(everything).not.toContain(TOKEN);
    });

    it("keeps the token and upstream text out of a failed fetch", async () => {
        mocks.guardedFetch.mockRejectedValue(new Error(`socket hang up ${TOKEN}`));
        const { events, everything } = await compare({ case_id: 11, passage: "Privacy." });
        expect(compared(events)).toEqual({
            type: "indiankanoon_compare_passage",
            error: expect.any(String),
        });
        expect(everything).not.toContain(TOKEN);
        expect(everything).not.toContain("socket hang up");
    });
});
