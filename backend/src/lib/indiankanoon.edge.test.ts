import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Edge cases for the Indian Kanoon client. No real network: guardedFetch and
// the Firecrawl search are mocked.
const mocks = vi.hoisted(() => ({
    guardedFetch: vi.fn(),
    firecrawlSearch: vi.fn(),
    firecrawlSelfHosted: vi.fn(() => false),
}));
vi.mock("./mcp/client", () => ({ guardedFetch: mocks.guardedFetch }));
vi.mock("./webSearch/firecrawl", () => ({
    firecrawlSearch: mocks.firecrawlSearch,
    firecrawlSelfHosted: mocks.firecrawlSelfHosted,
}));

import {
    IndianKanoonError,
    getIndianKanoonCaseOpinions,
    getIndianKanoonCases,
    indianKanoonHtmlToText,
    searchIndianKanoonCaseLaw,
    verifyIndianKanoonCitations,
} from "./indiankanoon";

const TOKEN = "sekret-token-9f8e7d";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

type SearchResult = {
    source?: string;
    results: {
        clusterId: number;
        caseName: string | null;
        citation: string | null;
        court: string | null;
        dateFiled: string | null;
        citationCount: number | null;
        snippet: string | null;
        url: string;
    }[];
};

type VerifyResult = {
    citationsSubmitted: number;
    source?: string;
    results: {
        citation: string | null;
        status: string;
        message: string | null;
        clusters: { id: number; url: string }[];
    }[];
};

const formInputOf = (call: unknown[]) =>
    new URL(call[0] as string).searchParams.get("formInput");

const catchError = (promise: Promise<unknown>) =>
    promise.then(
        () => {
            throw new Error("expected a rejection");
        },
        (error: unknown) => error as IndianKanoonError,
    );

let logged: string[];

beforeEach(() => {
    mocks.guardedFetch.mockReset();
    mocks.firecrawlSearch.mockReset();
    mocks.firecrawlSelfHosted.mockReset();
    mocks.firecrawlSelfHosted.mockReturnValue(false);
    logged = [];
    const capture = (...args: unknown[]) => {
        logged.push(
            args
                .map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a)))
                .join(" "),
        );
    };
    vi.spyOn(console, "warn").mockImplementation(capture);
    vi.spyOn(console, "log").mockImplementation(capture);
    vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(() => {
    vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// AC1: search request shape and formInput encoding
// ---------------------------------------------------------------------------

describe("search formInput encoding", () => {
    it.each([
        ['"right to privacy"', '"right to privacy"'],
        ["A & B", "A & B"],
        ["C++ #hashtag a+b", "C++ #hashtag a+b"],
        ["निजता का अधिकार", "निजता का अधिकार"],
        ["தனியுரிமை உரிமை", "தனியுரிமை உரிமை"],
        ["100% = ?&pagenum=7", "100% = ?&pagenum=7"],
    ])("round-trips %s exactly and keeps pagenum=0", async (query, expected) => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        await searchIndianKanoonCaseLaw({ query, apiToken: TOKEN });
        const [url] = mocks.guardedFetch.mock.calls[0];
        const parsed = new URL(url as string);
        expect(parsed.origin + parsed.pathname).toBe("https://api.indiankanoon.org/search/");
        expect(parsed.hash).toBe("");
        expect([...parsed.searchParams.keys()].sort()).toEqual(["formInput", "pagenum"]);
        expect(parsed.searchParams.get("formInput")).toBe(expected);
        expect(parsed.searchParams.getAll("pagenum")).toEqual(["0"]);
    });

    it("sends a very long query intact", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        const query = "section 302 IPC ".repeat(700).trim();
        await searchIndianKanoonCaseLaw({ query, apiToken: TOKEN });
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe(query);
    });

    it("trims the token and sends it only in the Authorization header", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        await searchIndianKanoonCaseLaw({ query: "q", apiToken: `  ${TOKEN}\n` });
        const [url, init] = mocks.guardedFetch.mock.calls[0];
        expect(init.headers).toMatchObject({
            Authorization: `Token ${TOKEN}`,
            Accept: "application/json",
        });
        expect(url).not.toContain(TOKEN);
    });

    it.each(["", "   ", "\t\n", null, undefined])(
        "treats token %j as not connected and sends nothing",
        async (apiToken) => {
            const error = await catchError(
                searchIndianKanoonCaseLaw({ query: "q", apiToken }),
            );
            expect(error.kind).toBe("not_connected");
            expect(mocks.guardedFetch).not.toHaveBeenCalled();
        },
    );

    it("drops a court filter that would inject extra operators", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        await searchIndianKanoonCaseLaw({
            query: "bail",
            court: "supremecourt fromdate:01-01-1900",
            apiToken: TOKEN,
        });
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe("bail");
    });

    it("keeps a comma-separated court list", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        await searchIndianKanoonCaseLaw({ query: "bail", court: "delhi,bombay", apiToken: TOKEN });
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe("bail doctypes:delhi,bombay");
    });

    it("converts single-digit day-first and timestamped dates, ignores prose dates", async () => {
        mocks.guardedFetch.mockImplementation(async () => json({ docs: [] }));
        await searchIndianKanoonCaseLaw({
            query: "q",
            filedAfter: "1/2/2017",
            filedBefore: "2018-12-31T10:00:00Z",
            apiToken: TOKEN,
        });
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe(
            "q fromdate:01-02-2017 todate:31-12-2018",
        );
        mocks.guardedFetch.mockClear();
        await searchIndianKanoonCaseLaw({
            query: "q",
            filedAfter: "24 April 1973",
            filedBefore: "",
            apiToken: TOKEN,
        });
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe("q");
    });
});

// ---------------------------------------------------------------------------
// AC1: response mapping with missing/odd fields
// ---------------------------------------------------------------------------

describe("search response mapping edges", () => {
    it.each([
        [{}],
        [{ docs: null }],
        [{ docs: {} }],
        [{ docs: [] }],
        [{ docs: [null, "x", 5, { tid: "7" }, { tid: 0 }, { title: "no tid" }] }],
    ])("returns no results for %j", async (body) => {
        mocks.guardedFetch.mockResolvedValue(json(body));
        const result = (await searchIndianKanoonCaseLaw({
            query: "q",
            apiToken: TOKEN,
        })) as SearchResult;
        expect(result.results).toEqual([]);
    });

    it("maps a doc with only a tid to nulls, never NaN or 'Invalid Date'", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [{ tid: 5 }] }));
        const result = (await searchIndianKanoonCaseLaw({
            query: "q",
            apiToken: TOKEN,
        })) as SearchResult;
        expect(result.results).toEqual([
            {
                clusterId: 5,
                caseName: null,
                citation: null,
                court: null,
                dateFiled: null,
                citationCount: null,
                snippet: null,
                url: "https://indiankanoon.org/doc/5/",
            },
        ]);
    });

    it.each([
        ["1973-04-24", "24/04/1973"],
        ["1973-04-24T00:00:00Z", "24/04/1973"],
        ["24/04/1973", "24/04/1973"],
        ["24-4-1973", "24/04/1973"],
        ["24 April 1973", null],
        ["", null],
        ["   ", null],
        [19730424, null],
        [null, null],
    ])("shows publishdate %j as %j", async (publishdate, expected) => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [{ tid: 1, publishdate }] }));
        const result = (await searchIndianKanoonCaseLaw({
            query: "q",
            apiToken: TOKEN,
        })) as SearchResult;
        expect(result.results[0].dateFiled).toBe(expected);
        expect(JSON.stringify(result)).not.toMatch(/Invalid Date|NaN/);
    });

    it.each([
        ["3", null],
        [Number.NaN, null],
        [0, 0],
        [12, 12],
    ])("maps numcites %j to citationCount %j", async (numcites, expected) => {
        // NaN does not survive JSON, so build the Response by hand.
        mocks.guardedFetch.mockResolvedValue(
            new Response(
                `{"docs":[{"tid":1,"numcites":${typeof numcites === "string" ? `"${numcites}"` : Number.isNaN(numcites) ? "null" : numcites}}]}`,
            ),
        );
        const result = (await searchIndianKanoonCaseLaw({
            query: "q",
            apiToken: TOKEN,
        })) as SearchResult;
        expect(result.results[0].citationCount).toBe(expected);
    });

    it.each([
        [0, 1],
        [1, 1],
        [2.9, 2],
        [20, 20],
        [21, 20],
        [-5, 1],
        [undefined, 10],
    ])("clamps limit %j to %i results", async (limit, count) => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: Array.from({ length: 25 }, (_, i) => ({ tid: i + 1 })) }),
        );
        const result = (await searchIndianKanoonCaseLaw({
            query: "q",
            limit,
            apiToken: TOKEN,
        })) as SearchResult;
        expect(result.results).toHaveLength(count);
    });
});

// ---------------------------------------------------------------------------
// AC4: HTML sanitising
// ---------------------------------------------------------------------------

describe("indianKanoonHtmlToText edges", () => {
    it("drops an upper-case <SCRIPT> block", () => {
        expect(indianKanoonHtmlToText("<SCRIPT type='x'>alert(1)</script>ok")).toBe("ok");
    });

    it("leaves no markup after nested scripts", () => {
        const text = indianKanoonHtmlToText("<script><script>x</script>y</script>z");
        expect(text).not.toMatch(/[<>]/);
        expect(text).not.toContain("x");
        expect(text.endsWith("z")).toBe(true);
    });

    it("drops the body of an unclosed <script> (it would run to the end of the document)", () => {
        const text = indianKanoonHtmlToText("Held<script>alert(document.cookie)");
        expect(text).not.toContain("alert");
    });

    it("leaves no CSS rule text behind a </style> inside a string", () => {
        const text = indianKanoonHtmlToText(
            '<style>a{content:"</style>"} p{color:red}</style>after',
        );
        expect(text).not.toContain("color");
        expect(text).not.toContain("content:");
        expect(text.endsWith("after")).toBe(true);
    });

    it("decodes entities once: &amp;lt; stays the literal text &lt;", () => {
        expect(indianKanoonHtmlToText("&amp;lt;b&amp;gt; &amp;amp;")).toBe("&lt;b&gt; &amp;");
    });

    it("decodes &nbsp;, rupee in decimal and hex, and ignores out-of-range code points", () => {
        expect(indianKanoonHtmlToText("Rs&nbsp;&#8377;5 &#x20B9;6 &#xFFFFFFFF;x")).toBe(
            "Rs ₹5 ₹6 x",
        );
    });

    it("turns encoded tags into plain text, not markup", () => {
        expect(indianKanoonHtmlToText("&lt;script&gt;x&lt;/script&gt;")).toBe(
            "<script>x</script>",
        );
    });

    it("turns <br> variants into newlines", () => {
        expect(indianKanoonHtmlToText("a<br>b<br/>c<BR />d")).toBe("a\nb\nc\nd");
    });

    it.each([[""], ["<p></p>"], ["<script>x</script>"], [null], [42], [{}]])(
        "returns an empty string for %j",
        (value) => {
            expect(indianKanoonHtmlToText(value)).toBe("");
        },
    );

    it("handles a 2 MB document quickly", () => {
        const start = Date.now();
        const text = indianKanoonHtmlToText(`<p>${"word ".repeat(400_000)}</p>`);
        expect(text.length).toBeGreaterThan(1_000_000);
        expect(Date.now() - start).toBeLessThan(2000);
    });

    it("does not go quadratic on many unclosed <script> / <!-- openers", () => {
        const start = Date.now();
        indianKanoonHtmlToText("<script>".repeat(30_000));
        indianKanoonHtmlToText("<!--".repeat(30_000));
        expect(Date.now() - start).toBeLessThan(1000);
    });
});

// ---------------------------------------------------------------------------
// AC2: citation verification
// ---------------------------------------------------------------------------

describe("verifyIndianKanoonCitations edges", () => {
    it("dedupes spacing/case variants of one citation to a single quoted request", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: [{ tid: 1, title: "K.S. Puttaswamy, (2017) 10 SCC 1" }] }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1", "(2017)10 scc 1", "  (2017)  10  SCC  1  "],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
        expect(formInputOf(mocks.guardedFetch.mock.calls[0])).toBe('"(2017) 10 SCC 1"');
        expect(result.results.map((r) => r.status)).toEqual(["ok", "ok", "ok"]);
    });

    it("reads written variants as one canonical citation and looks it up once", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        const result = (await verifyIndianKanoonCitations({
            citations: ["2017 (10) SCC 1", "[2017] 10 S.C.C. 1"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
        expect(result.results.map((r) => [r.citation, r.status])).toEqual([
            ["(2017) 10 SCC 1", "not_found"],
            ["(2017) 10 SCC 1", "not_found"],
        ]);
    });

    it("keeps order in a mixed valid/invalid list", async () => {
        mocks.guardedFetch.mockImplementation(async (url: string) => {
            const form = new URL(url).searchParams.get("formInput");
            return json({
                docs: form === '"AIR 1973 SC 1461"'
                    ? [{ tid: 2, title: "Kesavananda Bharati, AIR 1973 SC 1461" }]
                    : [],
            });
        });
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1", "not a citation", "AIR 1973 SC 1461", "", "   "],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.citationsSubmitted).toBe(3);
        expect(result.results.map((r) => [r.citation, r.status])).toEqual([
            ["(2017) 10 SCC 1", "not_found"],
            ["not a citation", "invalid"],
            ["AIR 1973 SC 1461", "ok"],
        ]);
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(2);
    });

    it.each([[undefined], [[]], [["", "  "]], ["(2017) 10 SCC 1" as unknown as string[]]])(
        "asks for input for %j",
        async (citations) => {
            expect(await verifyIndianKanoonCitations({ citations, apiToken: TOKEN })).toEqual({
                error: "Provide at least one citation or case name.",
            });
            expect(mocks.guardedFetch).not.toHaveBeenCalled();
        },
    );

    it("caps the submitted list at 250", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [] }));
        const result = (await verifyIndianKanoonCitations({
            citations: Array.from({ length: 260 }, () => "(2017) 10 SCC 1"),
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.citationsSubmitted).toBe(250);
        expect(result.results).toHaveLength(250);
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    });

    it("runs at most 4 lookups at once", async () => {
        let inFlight = 0;
        let peak = 0;
        mocks.guardedFetch.mockImplementation(async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            return json({ docs: [] });
        });
        const citations = Array.from({ length: 10 }, (_, i) => `(2017) ${i + 1} SCC 1`);
        const result = (await verifyIndianKanoonCitations({
            citations,
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(10);
        expect(peak).toBe(4);
        expect(result.results.every((r) => r.status === "not_found")).toBe(true);
    });

    it("fails the whole verification when one lookup gets a 5xx (no partial results)", async () => {
        // Documents current behaviour: a single upstream failure rejects the
        // batch with the fixed "unavailable" message.
        mocks.guardedFetch.mockImplementation(async (url: string) => {
            const form = new URL(url).searchParams.get("formInput");
            return form === '"(2017) 2 SCC 1"'
                ? new Response(`upstream boom ${TOKEN}`, { status: 502 })
                : json({ docs: [] });
        });
        const error = await catchError(
            verifyIndianKanoonCitations({
                citations: ["(2017) 1 SCC 1", "(2017) 2 SCC 1", "(2017) 3 SCC 1"],
                apiToken: TOKEN,
            }),
        );
        expect(error).toBeInstanceOf(IndianKanoonError);
        expect(error.kind).toBe("unavailable");
        expect(error.message).not.toContain(TOKEN);
    });

    it("does not count a near-miss title '(2017) 10 SCC 11' as '(2017) 10 SCC 1'", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: [{ tid: 11, title: "Other v. State, (2017) 10 SCC 11" }] }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.results[0].status).not.toBe("ok");
    });

    it("does not count 'AIR 1973 SC 1461' as 'AIR 1973 SC 146'", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: [{ tid: 7, title: "Kesavananda Bharati, AIR 1973 SC 1461" }] }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["AIR 1973 SC 146"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.results[0].status).not.toBe("ok");
    });

    it("picks the exact title over a near-miss title", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                docs: [
                    { tid: 11, title: "Other v. State, (2017) 10 SCC 11", numcites: 99 },
                    { tid: 1, title: "K.S. Puttaswamy, (2017) 10 SCC 1", numcites: 1 },
                ],
            }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.results[0].status).toBe("ok");
        expect(result.results[0].clusters.map((c) => c.id)).toEqual([1]);
    });

    it("matches on the doc's citation field when the title lacks it", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: [{ tid: 3, title: "A v. B", citation: "(2017) 10 SCC 1" }] }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.results[0]).toMatchObject({ status: "ok", clusters: [{ id: 3 }] });
    });

    it("orders ambiguous candidates with missing numcites last and caps them at 5", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                docs: [
                    { tid: 1, headline: "relied on (2017) 10 SCC 1" },
                    { tid: 2, headline: "(2017) 10 SCC 1", numcites: 5 },
                    { tid: 3, headline: "(2017) 10 SCC 1", numcites: 9 },
                    { tid: 4, headline: "(2017) 10 SCC 1", numcites: 1 },
                    { tid: 5, headline: "(2017) 10 SCC 1", numcites: 2 },
                    { tid: 6, headline: "(2017) 10 SCC 1", numcites: 3 },
                ],
            }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: TOKEN,
        })) as VerifyResult;
        expect(result.results[0].status).toBe("ambiguous");
        expect(result.results[0].clusters.map((c) => c.id)).toEqual([3, 2, 6, 5, 4]);
    });

    it("does not fall back on a 5xx even when Firecrawl is usable", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 500 }));
        const error = await catchError(
            verifyIndianKanoonCitations({
                citations: ["(2017) 10 SCC 1"],
                apiToken: TOKEN,
                firecrawlKey: "fc",
            }),
        );
        expect(error.kind).toBe("unavailable");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });

    it("does not fall back on a 429 during verification", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 429 }));
        const error = await catchError(
            verifyIndianKanoonCitations({
                citations: ["(2017) 10 SCC 1"],
                apiToken: TOKEN,
                firecrawlKey: "fc",
            }),
        );
        expect(error.kind).toBe("rate_limit");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// AC3: Firecrawl fallback
// ---------------------------------------------------------------------------

describe("web-search fallback edges", () => {
    const hit = (url: string, title = "T - Indian Kanoon") => ({ url, title, snippet: "s" });

    it("keeps only indiankanoon.org /doc and /docfragment URLs and canonicalises them", async () => {
        mocks.firecrawlSearch.mockResolvedValue([
            hit("https://indiankanoon.org/doc/101/?type=print"),
            hit("https://indiankanoon.org/doc/102"),
            hit("http://indiankanoon.org/doc/103/"),
            hit("https://indiankanoon.org.evil.com/doc/104/"),
            hit("https://evilindiankanoon.org/doc/105/"),
            hit("https://indiankanoon.org/docfragment/106/?formInput=x"),
            hit("https://INDIANKANOON.ORG/doc/107/"),
            hit("https://indiankanoon.org/doc/108/#para"),
            hit("https://evil.com/?u=https://indiankanoon.org/doc/109/"),
            hit("https://evil.com/indiankanoon.org/doc/110/"),
            hit("https://indiankanoon.org/search/?formInput=doc/111/"),
            hit("https://indiankanoon.org/doc/112/extra/"),
        ]);
        const result = (await searchIndianKanoonCaseLaw({
            query: "privacy",
            firecrawlKey: "fc",
        })) as SearchResult;
        expect(result.source).toBe("web_search");
        expect(result.results.map((r) => r.clusterId)).toEqual([101, 102, 103, 106, 107, 108]);
        for (const r of result.results) {
            expect(r.url).toBe(`https://indiankanoon.org/doc/${r.clusterId}/`);
            expect(r.caseName).toBe("T");
        }
    });

    it("passes the quoted citation to Firecrawl when verifying without a token", async () => {
        mocks.firecrawlSearch.mockResolvedValue([]);
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017)10 scc 1"],
            firecrawlKey: " fc ",
        })) as VerifyResult;
        expect(mocks.firecrawlSearch).toHaveBeenCalledWith(
            'site:indiankanoon.org "(2017) 10 SCC 1"',
            "fc",
            expect.anything(),
        );
        expect(result.source).toBe("web_search");
        expect(result.results[0].status).toBe("not_found");
    });

    it("treats a blank Firecrawl key without self-hosting as unavailable fallback", async () => {
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "q", firecrawlKey: "   " }),
        );
        expect(error.kind).toBe("not_connected");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });

    it.each([
        ["403", 403],
        ["401", 401],
    ])("falls back on IK %s and maps a Firecrawl failure to unavailable", async (_l, status) => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status }));
        const firecrawlError = Object.assign(
            new Error(`429 Too Many Requests key=fc-secret ${TOKEN}`),
            { status: 429 },
        );
        mocks.firecrawlSearch.mockRejectedValue(firecrawlError);
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "q", apiToken: TOKEN, firecrawlKey: "fc-secret" }),
        );
        expect(error).toBeInstanceOf(IndianKanoonError);
        expect(error.kind).toBe("unavailable");
        expect(error.message).not.toMatch(/fc-secret|sekret|429/);
    });

    it("maps IK 401 then Firecrawl 5xx to unavailable", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 401 }));
        mocks.firecrawlSearch.mockRejectedValue(
            Object.assign(new Error("502 Bad Gateway"), { status: 502 }),
        );
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "q", apiToken: TOKEN, firecrawlKey: "fc" }),
        );
        expect(error.kind).toBe("unavailable");
    });

    it("raises the credentials error on IK 401 when no fallback is usable", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 401 }));
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "q", apiToken: TOKEN, firecrawlKey: "  " }),
        );
        expect(error.kind).toBe("credentials");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// AC4: typed errors, fixed messages, redacted logs
// ---------------------------------------------------------------------------

describe("error typing and redaction", () => {
    it.each([
        [402, "bad_request"],
        [404, "bad_request"],
        [499, "bad_request"],
        [500, "unavailable"],
        [599, "unavailable"],
    ])("maps HTTP %i to %s without reading the body", async (status, kind) => {
        const response = new Response(`echo Token ${TOKEN} formInput=secret-query`, { status });
        mocks.guardedFetch.mockResolvedValue(response);
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "secret-query", apiToken: TOKEN }),
        );
        expect(error.kind).toBe(kind);
        expect(response.bodyUsed).toBe(false);
        expect(error.message).not.toMatch(/sekret|secret-query|indiankanoon\.org\/search/);
    });

    it.each([
        ["a JSON array", "[1,2]"],
        ["JSON null", "null"],
        ["a JSON string", '"ok"'],
        ["HTML", "<html>Token sekret</html>"],
        ["an empty body", ""],
    ])("maps a 200 with %s to unavailable", async (_label, body) => {
        mocks.guardedFetch.mockResolvedValue(new Response(body, { status: 200 }));
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "q", apiToken: TOKEN }),
        );
        expect(error.kind).toBe("unavailable");
    });

    it("never puts the token, URL query or upstream text in messages or logs", async () => {
        mocks.guardedFetch.mockRejectedValue(
            new Error(
                `fetch failed https://api.indiankanoon.org/search/?formInput=secret-query Authorization: Token ${TOKEN}`,
            ),
        );
        const error = await catchError(
            searchIndianKanoonCaseLaw({ query: "secret-query", apiToken: TOKEN }),
        );
        expect(error.kind).toBe("unavailable");
        expect(error.message).not.toMatch(/sekret|secret-query|formInput/);
        const all = logged.join("\n");
        expect(all).not.toContain(TOKEN);
        expect(all).not.toContain("secret-query");
    });

    it("does not log the Firecrawl error text either", async () => {
        mocks.firecrawlSearch.mockRejectedValue(new Error(`bad key fc-secret ${TOKEN}`));
        await catchError(searchIndianKanoonCaseLaw({ query: "q", firecrawlKey: "fc-secret" }));
        const all = logged.join("\n");
        expect(all).not.toContain("fc-secret");
        expect(all).not.toContain(TOKEN);
    });
});

// ---------------------------------------------------------------------------
// AC1: document fetch
// ---------------------------------------------------------------------------

describe("getIndianKanoonCaseOpinions edges", () => {
    it("trims the token and keeps the doc URL free of it", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ doc: "<p>x</p>" }));
        await getIndianKanoonCaseOpinions({ clusterId: 9, apiToken: ` ${TOKEN} ` });
        const [url, init] = mocks.guardedFetch.mock.calls[0];
        expect(url).toBe("https://api.indiankanoon.org/doc/9/");
        expect(init.headers).toMatchObject({ Authorization: `Token ${TOKEN}` });
    });

    it("floors a fractional id", async () => {
        mocks.guardedFetch.mockResolvedValue(json({}));
        await getIndianKanoonCaseOpinions({ clusterId: 9.8, apiToken: TOKEN });
        expect(mocks.guardedFetch.mock.calls[0][0]).toBe("https://api.indiankanoon.org/doc/9/");
    });

    it.each([[0], [Number.NaN], [Number.POSITIVE_INFINITY], [undefined]])(
        "rejects clusterId %j without a request",
        async (clusterId) => {
            expect(await getIndianKanoonCaseOpinions({ clusterId, apiToken: TOKEN })).toEqual({
                error: "clusterId is required.",
            });
            expect(mocks.guardedFetch).not.toHaveBeenCalled();
        },
    );

    it.each([[-5], [0.5]])("does not request /doc/ for non-positive id %j", async (clusterId) => {
        mocks.guardedFetch.mockResolvedValue(json({}));
        const result = await getIndianKanoonCaseOpinions({ clusterId, apiToken: TOKEN });
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
        expect(result).toEqual({ error: "clusterId is required." });
    });

    it("survives a doc with every field missing", async () => {
        mocks.guardedFetch.mockResolvedValue(json({}));
        const result = await getIndianKanoonCaseOpinions({ clusterId: 3, apiToken: TOKEN });
        expect(result).toMatchObject({
            id: 3,
            caseName: null,
            court: null,
            dateFiled: null,
            opinions: [{ opinionId: 3, text: null }],
        });
        expect(JSON.stringify(result)).not.toMatch(/Invalid Date|NaN|undefined/);
    });

    it.each([
        ["24 April 1973", null],
        ["", null],
        ["1973-04-24", "1973-04-24"],
        ["24/04/1973", "1973-04-24"],
    ])("normalises the doc publishdate %j to %j", async (publishdate, expected) => {
        mocks.guardedFetch.mockResolvedValue(json({ publishdate }));
        const result = (await getIndianKanoonCaseOpinions({
            clusterId: 3,
            apiToken: TOKEN,
        })) as { dateFiled: string | null };
        expect(result.dateFiled).toBe(expected);
    });

    it.each([
        [3000, false, 3000, false],
        [3001, false, 3000, true],
        [1000, true, 1000, false],
    ])(
        "text of %i chars (full=%s, maxChars=1000 when full) -> %i chars, truncated=%s",
        async (size, includeFullText, length, truncated) => {
            mocks.guardedFetch.mockResolvedValue(json({ doc: "y".repeat(size) }));
            const result = (await getIndianKanoonCaseOpinions({
                clusterId: 3,
                includeFullText,
                maxChars: includeFullText ? 999 : undefined,
                apiToken: TOKEN,
            })) as { opinions: { text: string }[] };
            expect(result.opinions[0].text).toHaveLength(length);
            expect(result.opinions[0].text.endsWith("…")).toBe(truncated);
        },
    );

    it("does not fall back to web search for a document fetch", async () => {
        const error = await catchError(
            getIndianKanoonCaseOpinions({ clusterId: 3, apiToken: " ", }),
        );
        expect(error.kind).toBe("not_connected");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });
});

describe("getIndianKanoonCases edges", () => {
    it("fetches each distinct floored id once", async () => {
        mocks.guardedFetch.mockImplementation(async () => json({}));
        const result = await getIndianKanoonCases({ clusterIds: [5, 5.7, 5], apiToken: TOKEN });
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
        expect(result.cases).toHaveLength(1);
    });

    it.each([[[]], [[0, -1, Number.NaN, Number.POSITIVE_INFINITY]], [undefined]])(
        "asks for ids for %j",
        async (clusterIds) => {
            expect(await getIndianKanoonCases({ clusterIds, apiToken: TOKEN })).toEqual({
                error: "clusterIds is required.",
                cases: [],
            });
        },
    );

    it("returns partial results when one document fails", async () => {
        mocks.guardedFetch.mockImplementation(async (url: string) =>
            url.endsWith("/doc/2/")
                ? new Response(`boom ${TOKEN}`, { status: 503 })
                : json({ title: "Fine" }),
        );
        const result = (await getIndianKanoonCases({
            clusterIds: [1, 2],
            apiToken: TOKEN,
        })) as { cases: { clusterId: number; error?: string; caseName?: string | null }[] };
        expect(result.cases[0]).toMatchObject({ clusterId: 1, caseName: "Fine" });
        expect(result.cases[1].clusterId).toBe(2);
        expect(result.cases[1].error).toBe(new IndianKanoonError("unavailable").message);
        expect(JSON.stringify(result)).not.toContain(TOKEN);
    });
});
