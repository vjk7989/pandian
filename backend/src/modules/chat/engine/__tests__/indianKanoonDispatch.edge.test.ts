import { beforeEach, describe, expect, it, vi } from "vitest";

// Edge cases for C2 through the real dispatcher and the real Indian Kanoon
// client. No network: guardedFetch and the Firecrawl search are mocked.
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
import { INDIANKANOON_TOOLS, INDIANKANOON_TOOL_NAMES } from "../tools/indianKanoonTools";
import type { IndianKanoonTurnState } from "../tools/indianKanoonTurnState";

const TOKEN = "ik-sekret-token-4c3b2a";
const FIRECRAWL = "fc-sekret-key-1a2b";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

type Call = { id: string; name: string; args: unknown };

async function dispatch(
    calls: Call[],
    keys: { indiankanoon?: string | null; firecrawl?: string | null } = {
        indiankanoon: TOKEN,
    },
    state: IndianKanoonTurnState = { casesByClusterId: new Map() },
) {
    const written: string[] = [];
    const out = await runToolCalls(
        calls.map((c) => ({
            id: c.id,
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
        keys as never,
    );
    const results = out.toolResults as { tool_call_id: string; content: string }[];
    const events = written
        .filter((w) => w.startsWith("data: "))
        .map((w) => JSON.parse(w.slice(6)) as Record<string, unknown> & { type: string });
    return { out, results, events, written: written.join(""), state };
}

const formInputs = () =>
    mocks.guardedFetch.mock.calls
        .map((c) => new URL(c[0] as string).searchParams.get("formInput"))
        .filter((v): v is string => v !== null);

beforeEach(() => {
    mocks.guardedFetch.mockReset();
    mocks.firecrawlSearch.mockReset();
    mocks.firecrawlSelfHosted.mockReset();
    mocks.firecrawlSelfHosted.mockReturnValue(false);
    mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
});

// ---------------------------------------------------------------------------
// AC2: every schema'd name is callable through the dispatcher.
// ---------------------------------------------------------------------------

describe("every advertised Indian Kanoon tool is routed", () => {
    const argsFor: Record<string, unknown> = {
        [INDIANKANOON_TOOL_NAMES.searchCaseLaw]: { query: "privacy" },
        [INDIANKANOON_TOOL_NAMES.getCases]: { clusterIds: [9] },
        [INDIANKANOON_TOOL_NAMES.findInCase]: { clusterId: 9, query: "privacy" },
        [INDIANKANOON_TOOL_NAMES.readCase]: { clusterId: 9 },
        [INDIANKANOON_TOOL_NAMES.verifyCitations]: { citations: ["(2017) 10 SCC 1"] },
    };

    it.each(INDIANKANOON_TOOLS.map((t) => t.function.name))(
        "%s returns a tool result for its call id",
        async (name) => {
            const { results } = await dispatch([{ id: `call-${name}`, name, args: argsFor[name] ?? {} }]);
            expect(results.map((r) => r.tool_call_id)).toContain(`call-${name}`);
        },
    );
});

// ---------------------------------------------------------------------------
// Court filter: the value reaches C1 as doctypes:<value>.
// ---------------------------------------------------------------------------

describe("search court filter", () => {
    it.each(["supremecourt", "delhi", "kolkata", "tribunals"])(
        "passes %j through to Indian Kanoon as doctypes:<value>",
        async (court) => {
            await dispatch([
                { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy", court } },
            ]);
            expect(formInputs()).toEqual([`privacy doctypes:${court}`]);
        },
    );

    // The schema enum is the only guard today: the dispatcher forwards any
    // string and C1 only checks /^[a-z0-9_,-]+$/i. A model that ignores the
    // enum gets an unknown doctypes sent upstream.
    it.each(["us-supreme", "Delhi", "SUPREMECOURT", "delhi,us-supreme"])(
        "does not send an out-of-enum court %j upstream as doctypes",
        async (court) => {
            await dispatch([
                { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy", court } },
            ]);
            for (const input of formInputs()) {
                expect(input).not.toContain(`doctypes:${court}`);
            }
        },
    );

    it("drops a court value carrying operator syntax", async () => {
        await dispatch([
            {
                id: "s",
                name: INDIANKANOON_TOOL_NAMES.searchCaseLaw,
                args: { query: "privacy", court: "delhi fromdate:01-01-1900" },
            },
        ]);
        expect(formInputs()).toEqual(["privacy"]);
    });

    it("ignores a non-string court", async () => {
        await dispatch([
            { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy", court: 7 } },
        ]);
        expect(formInputs()).toEqual(["privacy"]);
    });
});

// ---------------------------------------------------------------------------
// Date filters.
// ---------------------------------------------------------------------------

describe("search date filters", () => {
    const search = (args: Record<string, unknown>) =>
        dispatch([
            { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "bail", ...args } },
        ]);

    it("converts DD/MM/YYYY to Indian Kanoon's DD-MM-YYYY", async () => {
        await search({ filedAfter: "01/02/2020", filedBefore: "31/12/2021" });
        expect(formInputs()).toEqual(["bail fromdate:01-02-2020 todate:31-12-2021"]);
    });

    it("pads single-digit day and month", async () => {
        await search({ filedAfter: "1/2/2020" });
        expect(formInputs()).toEqual(["bail fromdate:01-02-2020"]);
    });

    it("accepts ISO dates too", async () => {
        await search({ filedAfter: "2020-02-01", filedBefore: "2021-12-31T00:00:00Z" });
        expect(formInputs()).toEqual(["bail fromdate:01-02-2020 todate:31-12-2021"]);
    });

    it.each(["not a date", "", "2020", "Feb 1 2020", "01.02.2020"])(
        "drops an unparseable date %j",
        async (filedAfter) => {
            await search({ filedAfter });
            expect(formInputs()).toEqual(["bail"]);
        },
    );

    it("ignores a non-string date", async () => {
        await search({ filedAfter: 20200201 });
        expect(formInputs()).toEqual(["bail"]);
    });

    // Shape-valid but calendar-invalid dates are forwarded as written today.
    it.each(["31/31/2020", "32/01/2020", "00/00/2020", "2020-13-45"])(
        "does not forward a calendar-invalid date %j upstream",
        async (filedAfter) => {
            await search({ filedAfter });
            for (const input of formInputs()) expect(input).not.toContain("fromdate:");
        },
    );

    // Documents current behaviour: an inverted range is sent as given and
    // simply returns nothing; no error reaches the model.
    it("sends an inverted range (after > before) as given", async () => {
        const { results } = await search({ filedAfter: "31/12/2022", filedBefore: "01/01/2020" });
        expect(formInputs()).toEqual(["bail fromdate:31-12-2022 todate:01-01-2020"]);
        expect(JSON.parse(results[0].content)).toMatchObject({ results: [] });
    });
});

// ---------------------------------------------------------------------------
// AC3: verify statuses, links, match_count, citable registration.
// ---------------------------------------------------------------------------

const OK = "(2017) 10 SCC 1";
const AMBIG = "AIR 1973 SC 1461";
const NOTFOUND = "2023 INSC 123";
const INVALID = "Puttaswamy v Union of India";
const WEB = "(1978) 1 SCC 248";
const WEB_AMBIG = "(1980) 2 SCC 684";

function routeUpstream() {
    mocks.guardedFetch.mockImplementation(async (url: string) => {
        const input = new URL(url).searchParams.get("formInput") ?? "";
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
        if (input.includes("1978") || input.includes("1980")) {
            return new Response("", { status: 401 });
        }
        return json({ docs: [] });
    });
    mocks.firecrawlSearch.mockImplementation(async (query: string) => {
        if (query.includes("1978")) {
            return [
                {
                    url: "https://indiankanoon.org/doc/31/",
                    title: `Maneka Gandhi v Union of India ${WEB} - Indian Kanoon`,
                    snippet: "personal liberty",
                },
            ];
        }
        if (query.includes("1980")) {
            return [
                { url: "https://indiankanoon.org/doc/41/", title: "A - Indian Kanoon", snippet: `relied on ${WEB_AMBIG}` },
                { url: "https://indiankanoon.org/doc/42/", title: "B - Indian Kanoon", snippet: `followed ${WEB_AMBIG}` },
            ];
        }
        return [];
    });
}

type VerifyContent = {
    citationsSubmitted?: number;
    source?: string;
    error?: string;
    citationLinks?: { clusterId: number; markdown: string; dateFiled: string | null }[];
    results?: { citation: string; status: string; message: string; clusters: { id: number }[] }[];
};

const verify = (citations: unknown, keys = { indiankanoon: TOKEN, firecrawl: FIRECRAWL }) =>
    dispatch(
        [{ id: "v", name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations } }],
        keys,
    );

describe("verify with a mix of every status", () => {
    beforeEach(routeUpstream);

    it("gives each status its own clear text to the model", async () => {
        const { results } = await verify([OK, AMBIG, NOTFOUND, INVALID, WEB]);
        const content = JSON.parse(results[0].content) as VerifyContent;
        const byStatus = new Map(content.results!.map((r) => [r.status, r]));
        expect([...byStatus.keys()].sort()).toEqual(
            ["ambiguous", "invalid", "not_found", "ok", "web_match"],
        );
        expect(byStatus.get("ok")!.message).toMatch(/Read the judgment before relying/);
        expect(byStatus.get("ambiguous")!.message).toMatch(/confirm/i);
        expect(byStatus.get("not_found")!.message).toMatch(/unverified/i);
        expect(byStatus.get("invalid")!.message).toMatch(/Not a recognised Indian citation/);
        expect(byStatus.get("web_match")!.message).toMatch(/less authoritative/);
        expect(content.source).toBe("web_search");
    });

    it("links only ok and web_match citations", async () => {
        const { results } = await verify([OK, AMBIG, NOTFOUND, INVALID, WEB]);
        const content = JSON.parse(results[0].content) as VerifyContent;
        expect(content.citationLinks!.map((l) => l.clusterId).sort()).toEqual([11, 31]);
        for (const link of content.citationLinks!) {
            expect(link.markdown).not.toMatch(/\b2[12]\b/);
        }
    });

    it("counts match_count over ok and web_match only, and citation_count over submitted", async () => {
        const { events } = await verify([OK, AMBIG, NOTFOUND, INVALID, WEB]);
        const done = events.filter((e) => e.type === "indiankanoon_verify_citations");
        expect(done).toHaveLength(1);
        expect(done[0]).toMatchObject({ citation_count: 5, match_count: 2 });
        expect(done[0]).not.toHaveProperty("error");
        const start = events.find((e) => e.type === "indiankanoon_verify_citations_start");
        expect(start).toMatchObject({ citation_count: 5 });
    });

    it("does not register ambiguous candidates as citable", async () => {
        const { out, state } = await verify([OK, AMBIG, NOTFOUND, INVALID, WEB]);
        expect([...state.casesByClusterId.keys()].sort()).toEqual([11, 31]);
        const cited = (out.caseCitationEvents as { cluster_id?: number; clusterId?: number }[]).map(
            (e) => JSON.stringify(e),
        );
        for (const e of cited) {
            expect(e).not.toMatch(/"(cluster_id|clusterId)":2[12]\b/);
        }
        expect(cited.length).toBeGreaterThan(0);
    });

    it("an all-ambiguous call yields no links and match_count 0", async () => {
        const { results, events, state } = await verify([AMBIG]);
        const content = JSON.parse(results[0].content) as VerifyContent;
        expect(content.citationLinks).toEqual([]);
        expect(content.results![0].clusters.map((c) => c.id).sort()).toEqual([21, 22]);
        expect(events.find((e) => e.type === "indiankanoon_verify_citations")).toMatchObject({
            match_count: 0,
        });
        expect(state.casesByClusterId.size).toBe(0);
    });

    // A web search that finds several candidates is labelled web_match, so
    // every candidate becomes a citable link: ambiguity is lost.
    it("does not make several web-search candidates citable", async () => {
        const { results, state } = await verify([WEB_AMBIG]);
        const content = JSON.parse(results[0].content) as VerifyContent;
        expect(content.results![0].clusters.length).toBe(2);
        expect(content.citationLinks!.length).toBeLessThanOrEqual(1);
        expect(state.casesByClusterId.size).toBeLessThanOrEqual(1);
    });
});

describe("verify input edges", () => {
    beforeEach(routeUpstream);

    it("looks a duplicated citation up once and registers one case", async () => {
        const { results, events, state } = await verify([OK, "(2017)10 scc 1", OK]);
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
        const content = JSON.parse(results[0].content) as VerifyContent;
        expect(content.results).toHaveLength(3);
        expect(content.results!.every((r) => r.status === "ok")).toBe(true);
        expect(state.casesByClusterId.size).toBe(1);
        expect(events.find((e) => e.type === "indiankanoon_verify_citations")).toMatchObject({
            citation_count: 3,
        });
    });

    it("emits one case citation event per case, not per duplicate", async () => {
        const { out } = await verify([OK, OK]);
        const events = out.caseCitationEvents as unknown[];
        expect(events).toHaveLength(1);
    });

    it.each([
        ["an empty array", []],
        ["only blank strings", ["", "   "]],
        ["only non-strings", [1, null, { c: OK }]],
        ["a missing array", undefined],
    ])("returns a clear error for %s without calling upstream", async (_label, citations) => {
        const { results, events } = await verify(citations);
        const content = JSON.parse(results[0].content) as VerifyContent;
        expect(content.error).toMatch(/at least one citation/);
        expect(content.citationLinks).toBeUndefined();
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
        expect(events.find((e) => e.type === "indiankanoon_verify_citations")).toMatchObject({
            citation_count: 0,
            match_count: 0,
        });
    });

    it("tells the model an empty call needs citations, not case names", async () => {
        const { results } = await verify([]);
        expect((JSON.parse(results[0].content) as VerifyContent).error).not.toMatch(/case name/i);
    });
});

// ---------------------------------------------------------------------------
// AC4: fetched-case metadata to the model; events keep ISO.
// ---------------------------------------------------------------------------

describe("get_cases metadata", () => {
    it("shows court and a DD/MM/YYYY date to the model and keeps ISO in events", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                title: "A v B",
                docsource: "Delhi High Court",
                publishdate: "2019-03-04",
                doc: "<p>The appeal is allowed.</p>",
            }),
        );
        const { results, events, written } = await dispatch([
            { id: "g", name: INDIANKANOON_TOOL_NAMES.getCases, args: { clusterIds: [5] } },
        ]);
        const content = JSON.parse(results[0].content) as {
            cases: { court: string | null; dateFiled: string | null }[];
        };
        expect(content.cases[0]).toMatchObject({ court: "Delhi High Court", dateFiled: "04/03/2019" });
        const done = events.find((e) => e.type === "indiankanoon_get_cases") as unknown as {
            cases: { dateFiled: string | null }[];
        };
        expect(done.cases[0].dateFiled).toBe("2019-03-04");
        const opinions = events.filter((e) => e.type === "case_opinions");
        expect(opinions).toHaveLength(1);
        expect(JSON.stringify(opinions[0])).toContain("2019-03-04");
        expect(JSON.stringify(opinions[0])).not.toContain("04/03/2019");
        expect(written).not.toContain("<p>");
    });

    it("renders a case with no court or date without 'null' text or 'Invalid Date'", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ title: "<b>X</b> v Y", doc: "text" }));
        const { results, written } = await dispatch([
            { id: "g", name: INDIANKANOON_TOOL_NAMES.getCases, args: { clusterIds: [6] } },
        ]);
        const content = JSON.parse(results[0].content) as {
            cases: { case_name: string | null; court: unknown; dateFiled: unknown }[];
        };
        expect(content.cases[0].court).toBeNull();
        expect(content.cases[0].dateFiled).toBeNull();
        expect(content.cases[0].case_name).toBe("X v Y");
        for (const text of [results[0].content, written]) {
            expect(text).not.toMatch(/Invalid Date|NaN|"null"|undefined/);
            expect(text).not.toContain("<b>");
        }
    });

    it("keeps an unparseable upstream date out of the model's text", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ title: "X v Y", docsource: "Supreme Court of India", publishdate: "24 April 1973" }),
        );
        const { results } = await dispatch([
            { id: "g", name: INDIANKANOON_TOOL_NAMES.getCases, args: { clusterIds: [7] } },
        ]);
        const content = JSON.parse(results[0].content) as { cases: { dateFiled: unknown }[] };
        expect(content.cases[0].dateFiled).toBeNull();
        expect(results[0].content).not.toMatch(/Invalid Date|NaN/);
    });

    it("search results show the date DD/MM/YYYY and strip HTML from snippets", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                docs: [
                    {
                        tid: 8,
                        title: "<b>Puttaswamy</b>",
                        headline: "right to <b>privacy</b> &amp; dignity",
                        docsource: "Supreme Court of India",
                        publishdate: "2017-08-24",
                    },
                ],
            }),
        );
        const { results } = await dispatch([
            { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy" } },
        ]);
        const content = JSON.parse(results[0].content) as {
            results: { caseName: string; snippet: string; court: string; dateFiled: string }[];
        };
        expect(content.results[0]).toMatchObject({
            caseName: "Puttaswamy",
            snippet: "right to privacy & dignity",
            court: "Supreme Court of India",
            dateFiled: "24/08/2017",
        });
        expect(results[0].content).not.toMatch(/<\/?b>/);
    });
});

// ---------------------------------------------------------------------------
// Privacy: no token, raw HTML or upstream error text reaches the model.
// ---------------------------------------------------------------------------

describe("model-facing text never carries the token or upstream errors", () => {
    const LEAK = `<html><body>Traceback: Authorization: Token ${TOKEN} at db.internal:5432</body></html>`;

    const allCalls: Call[] = [
        { id: "s", name: INDIANKANOON_TOOL_NAMES.searchCaseLaw, args: { query: "privacy" } },
        { id: "g", name: INDIANKANOON_TOOL_NAMES.getCases, args: { clusterIds: [9] } },
        { id: "v", name: INDIANKANOON_TOOL_NAMES.verifyCitations, args: { citations: [OK] } },
    ];

    const assertClean = (text: string) => {
        expect(text).not.toContain(TOKEN);
        expect(text).not.toContain(FIRECRAWL);
        expect(text).not.toMatch(/<html|<body|Traceback|db\.internal/);
    };

    it.each([400, 401, 403, 404, 429, 500, 502])(
        "an HTTP %i with a leaky body is reported with repo-authored text",
        async (status) => {
            mocks.guardedFetch.mockResolvedValue(new Response(LEAK, { status }));
            const { results, written } = await dispatch(allCalls);
            expect(results).toHaveLength(3);
            for (const r of results) {
                assertClean(r.content);
                expect(r.content).toMatch(/Indian Kanoon/);
            }
            assertClean(written);
        },
    );

    it("a transport error whose message carries the token is not forwarded", async () => {
        mocks.guardedFetch.mockRejectedValue(new Error(LEAK));
        const { results, written } = await dispatch(allCalls);
        for (const r of results) {
            assertClean(r.content);
            expect(r.content).toMatch(/unavailable/i);
        }
        assertClean(written);
    });

    it("a Firecrawl failure after rejected credentials is not forwarded", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response(LEAK, { status: 401 }));
        mocks.firecrawlSearch.mockRejectedValue(new Error(`firecrawl ${FIRECRAWL} ${LEAK}`));
        const { results, written } = await dispatch(allCalls, {
            indiankanoon: TOKEN,
            firecrawl: FIRECRAWL,
        });
        for (const r of results) assertClean(r.content);
        assertClean(written);
    });

    it("sends the token only in the Authorization header", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        const { results, written } = await dispatch(allCalls);
        const [url, init] = mocks.guardedFetch.mock.calls[0] as [string, RequestInit];
        expect(url).not.toContain(TOKEN);
        expect((init.headers as Record<string, string>).Authorization).toBe(`Token ${TOKEN}`);
        for (const r of results) assertClean(r.content);
        assertClean(written);
    });

    it("without a token or web search, the model is told to add a token", async () => {
        const { results } = await dispatch(allCalls, {});
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
        for (const r of results) {
            expect(r.content).toMatch(/Add an Indian Kanoon API token/);
        }
    });
});
