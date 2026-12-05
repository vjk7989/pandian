import { beforeEach, describe, expect, it, vi } from "vitest";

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
    INDIANKANOON_TOKEN_REQUIRED_MESSAGE,
    IndianKanoonError,
    getIndianKanoonCaseOpinions,
    getIndianKanoonCases,
    indianKanoonHtmlToText,
    parseIndianKanoonTid,
    searchIndianKanoonCaseLaw,
    verifyIndianKanoonCitations,
} from "./indiankanoon";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

const doc = (tid: number, extra: Record<string, unknown> = {}) => ({
    tid,
    title: `Case ${tid}`,
    headline: "",
    docsource: "Supreme Court of India",
    publishdate: "2017-08-24",
    numcites: 3,
    ...extra,
});

beforeEach(() => {
    mocks.guardedFetch.mockReset();
    mocks.firecrawlSearch.mockReset();
    mocks.firecrawlSelfHosted.mockReset();
    mocks.firecrawlSelfHosted.mockReturnValue(false);
});

describe("searchIndianKanoonCaseLaw", () => {
    it("POSTs the encoded query with the Token header and a 0-based page", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ docs: [doc(1)] }));
        await searchIndianKanoonCaseLaw({
            query: "right to privacy & dignity",
            court: "supremecourt",
            filedAfter: "2017-01-02",
            filedBefore: "31/12/2018",
            apiToken: "tok",
        });
        const [url, init] = mocks.guardedFetch.mock.calls[0];
        const parsed = new URL(url as string);
        expect(parsed.origin + parsed.pathname).toBe("https://api.indiankanoon.org/search/");
        expect(parsed.searchParams.get("formInput")).toBe(
            "right to privacy & dignity doctypes:supremecourt fromdate:02-01-2017 todate:31-12-2018",
        );
        expect(parsed.searchParams.get("pagenum")).toBe("0");
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({
            Authorization: "Token tok",
            Accept: "application/json",
        });
    });

    it("maps a hit onto the cluster fields, with the date day-first", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                docs: [
                    doc(1234, {
                        title: "K.S. Puttaswamy v. Union of India",
                        headline: "the <b>right to privacy</b> &amp; liberty",
                    }),
                ],
            }),
        );
        const result = await searchIndianKanoonCaseLaw({ query: "privacy", apiToken: "t" });
        expect(result).toMatchObject({
            query: "privacy",
            results: [
                {
                    clusterId: 1234,
                    caseName: "K.S. Puttaswamy v. Union of India",
                    court: "Supreme Court of India",
                    dateFiled: "24/08/2017",
                    citationCount: 3,
                    snippet: "the right to privacy & liberty",
                    url: "https://indiankanoon.org/doc/1234/",
                },
            ],
        });
        expect(result).not.toHaveProperty("source");
    });

    it("requires a query", async () => {
        expect(await searchIndianKanoonCaseLaw({ query: "  ", apiToken: "t" })).toEqual({
            error: "query is required.",
        });
    });
});

describe("indianKanoonHtmlToText", () => {
    it("drops scripts and styles with their contents and decodes entities", () => {
        const text = indianKanoonHtmlToText(
            '<p>Held:&nbsp;the <b>Act</b> &amp; Rules &lt;apply&gt; &#8377;5</p><script>alert("x")</script><style>p{}</style><p>Next</p>',
        );
        expect(text).toBe("Held: the Act & Rules <apply> ₹5\n\nNext");
        expect(text).not.toContain("alert");
    });

    it("collapses whitespace and ignores non-strings", () => {
        expect(indianKanoonHtmlToText("a   \t b\n\n\n\nc")).toBe("a b\n\nc");
        expect(indianKanoonHtmlToText(undefined)).toBe("");
    });
});

describe("getIndianKanoonCaseOpinions", () => {
    it("POSTs /doc/<tid>/ and returns sanitised text under the old fields", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({
                title: "A v. B",
                docsource: "Delhi High Court",
                publishdate: "2019-03-04",
                doc: "<p>Judgment <script>steal()</script>text</p>",
            }),
        );
        const result = await getIndianKanoonCaseOpinions({
            clusterId: 42,
            includeFullText: true,
            apiToken: "tok",
        });
        const [url, init] = mocks.guardedFetch.mock.calls[0];
        expect(url).toBe("https://api.indiankanoon.org/doc/42/");
        expect(init.method).toBe("POST");
        expect(result).toMatchObject({
            id: 42,
            caseName: "A v. B",
            court: "Delhi High Court",
            dateFiled: "2019-03-04",
            url: "https://indiankanoon.org/doc/42/",
            source: "api",
            opinions: [{ opinionId: 42, type: "judgment", text: "Judgment text" }],
        });
    });

    it("trims text to the budget", async () => {
        mocks.guardedFetch.mockResolvedValue(json({ doc: `<p>${"x".repeat(5000)}</p>` }));
        const result = (await getIndianKanoonCaseOpinions({
            clusterId: 1,
            apiToken: "t",
        })) as { opinions: { text: string }[] };
        expect(result.opinions[0].text.length).toBe(3000);
    });

    it("needs a token", async () => {
        await expect(getIndianKanoonCaseOpinions({ clusterId: 1 })).rejects.toThrow(
            INDIANKANOON_TOKEN_REQUIRED_MESSAGE,
        );
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
    });

    it("getIndianKanoonCases reports a failing case without the upstream text", async () => {
        mocks.guardedFetch
            .mockResolvedValueOnce(json({ doc: "ok" }))
            .mockResolvedValueOnce(new Response("secret upstream detail", { status: 500 }));
        const result = (await getIndianKanoonCases({
            clusterIds: [1, 2, 2],
            apiToken: "t",
        })) as { cases: { clusterId: number; error?: string }[] };
        expect(result.cases.map((c) => c.clusterId)).toEqual([1, 2]);
        expect(result.cases[1].error).toBe(
            "Indian Kanoon is unavailable right now. Try again later.",
        );
        expect(JSON.stringify(result)).not.toContain("secret");
    });
});

describe("verifyIndianKanoonCitations", () => {
    const search = (docs: unknown[]) => json({ docs });

    it("finds a document whose title carries the citation, searching the quoted normalised form", async () => {
        mocks.guardedFetch.mockResolvedValue(
            search([doc(7, { title: "Puttaswamy, (2017) 10 SCC 1" }), doc(8)]),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["Puttaswamy (2017) 10 SCC 1"],
            apiToken: "t",
        })) as { results: { status: string; clusters: { id: number }[] }[]; citationLinks: unknown[] };
        const url = new URL(mocks.guardedFetch.mock.calls[0][0] as string);
        expect(url.searchParams.get("formInput")).toBe('"(2017) 10 SCC 1"');
        expect(result.results[0].status).toBe("ok");
        expect(result.results[0].clusters.map((c) => c.id)).toEqual([7]);
        expect(result.citationLinks).toHaveLength(1);
    });

    it("verifies AIR and INSC citations", async () => {
        mocks.guardedFetch.mockImplementation(async (url: string) => {
            const q = new URL(url).searchParams.get("formInput") ?? "";
            return q.includes("AIR")
                ? search([doc(11, { title: "Kesavananda, AIR 1973 SC 1461" })])
                : search([doc(12, { citation: "2023 INSC 1" })]);
        });
        const result = (await verifyIndianKanoonCitations({
            citations: ["AIR 1973 SC 1461", "2023 INSC 1"],
            apiToken: "t",
        })) as { results: { status: string; clusters: { id: number }[] }[] };
        expect(result.results.map((r) => [r.status, r.clusters[0]?.id])).toEqual([
            ["ok", 11],
            ["ok", 12],
        ]);
    });

    it("reports not_found when nothing matches", async () => {
        mocks.guardedFetch.mockResolvedValue(search([doc(1), doc(2)]));
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: "t",
        })) as { results: { status: string }[]; citationLinks: unknown[] };
        expect(result.results[0].status).toBe("not_found");
        expect(result.citationLinks).toEqual([]);
    });

    it("is ambiguous when several documents quote the citation, most cited first", async () => {
        mocks.guardedFetch.mockResolvedValue(
            search([
                doc(1, { headline: "relying on (2017) 10 SCC 1", numcites: 2 }),
                doc(2, { headline: "see (2017) 10 SCC 1", numcites: 9 }),
            ]),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: "t",
        })) as { results: { status: string; clusters: { id: number }[] }[] };
        expect(result.results[0].status).toBe("ambiguous");
        expect(result.results[0].clusters.map((c) => c.id)).toEqual([2, 1]);
    });

    it("marks text that is not an Indian citation invalid without a request", async () => {
        const result = (await verifyIndianKanoonCitations({
            citations: ["467 U.S. 837"],
            apiToken: "t",
        })) as { results: { status: string }[] };
        expect(result.results[0].status).toBe("invalid");
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
    });

    it("looks a repeated citation up once", async () => {
        mocks.guardedFetch.mockResolvedValue(search([]));
        await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1", "Puttaswamy v UoI (2017) 10 SCC 1"],
            apiToken: "t",
        });
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    });

    it("asks for input when there are no citations", async () => {
        expect(await verifyIndianKanoonCitations({ citations: [], apiToken: "t" })).toEqual({
            error: "Provide at least one citation or case name.",
        });
    });
});

describe("upstream failures", () => {
    const attempt = () => searchIndianKanoonCaseLaw({ query: "q", apiToken: "bad-token" });

    it.each([
        [401, "credentials"],
        [403, "credentials"],
        [429, "rate_limit"],
        [500, "unavailable"],
        [503, "unavailable"],
        [400, "bad_request"],
    ])("maps %i to %s without the upstream text", async (status, kind) => {
        mocks.guardedFetch.mockResolvedValue(
            new Response("bad-token leaked <html>stack trace</html>", { status }),
        );
        const error = await attempt().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(IndianKanoonError);
        expect((error as IndianKanoonError).kind).toBe(kind);
        expect((error as Error).message).not.toMatch(/bad-token|stack|html/i);
    });

    it("maps a network failure to unavailable", async () => {
        mocks.guardedFetch.mockRejectedValue(new Error("ECONNRESET 10.0.0.1"));
        const error = await attempt().catch((e: unknown) => e);
        expect((error as IndianKanoonError).kind).toBe("unavailable");
        expect((error as Error).message).not.toContain("10.0.0.1");
    });

    it("maps a malformed body to unavailable", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("not json", { status: 200 }));
        const error = await attempt().catch((e: unknown) => e);
        expect((error as IndianKanoonError).kind).toBe("unavailable");
    });
});

describe("web-search fallback", () => {
    const hits = [
        { url: "https://indiankanoon.org/doc/555/", title: "A v B - Indian Kanoon", snippet: "snippet" },
        { url: "https://indiankanoon.org.evil.example/doc/666/", title: "x", snippet: "" },
        { url: "https://indiankanoon.org/search/?formInput=x", title: "y", snippet: "" },
    ];

    it("searches site:indiankanoon.org when no token is connected", async () => {
        mocks.firecrawlSearch.mockResolvedValue(hits);
        const result = (await searchIndianKanoonCaseLaw({
            query: "privacy",
            firecrawlKey: "fc",
        })) as { source?: string; results: { clusterId: number; caseName: string }[] };
        expect(mocks.firecrawlSearch).toHaveBeenCalledWith(
            "site:indiankanoon.org privacy",
            "fc",
            expect.objectContaining({ fetch: expect.any(Function) }),
        );
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
        expect(result.source).toBe("web_search");
        expect(result.results).toEqual([
            expect.objectContaining({
                clusterId: 555,
                caseName: "A v B",
                url: "https://indiankanoon.org/doc/555/",
            }),
        ]);
    });

    it("falls back when Indian Kanoon rejects the token", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 401 }));
        mocks.firecrawlSearch.mockResolvedValue(hits);
        const result = (await searchIndianKanoonCaseLaw({
            query: "privacy",
            apiToken: "bad",
            firecrawlKey: "fc",
        })) as { source?: string };
        expect(result.source).toBe("web_search");
    });

    it("uses a self-hosted Firecrawl without a key", async () => {
        mocks.firecrawlSelfHosted.mockReturnValue(true);
        mocks.firecrawlSearch.mockResolvedValue(hits);
        await searchIndianKanoonCaseLaw({ query: "privacy" });
        expect(mocks.firecrawlSearch).toHaveBeenCalledWith(
            "site:indiankanoon.org privacy",
            null,
            expect.anything(),
        );
    });

    it("marks verified citations from the web as less authoritative", async () => {
        mocks.firecrawlSearch.mockResolvedValue([
            { url: "https://indiankanoon.org/doc/9/", title: "X, (2017) 10 SCC 1", snippet: "" },
        ]);
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            firecrawlKey: "fc",
        })) as { source?: string; results: { status: string }[] };
        expect(result.source).toBe("web_search");
        expect(result.results[0].status).toBe("web_match");
    });

    it("raises the connect error when neither a token nor Firecrawl is available", async () => {
        await expect(searchIndianKanoonCaseLaw({ query: "privacy" })).rejects.toThrow(
            INDIANKANOON_TOKEN_REQUIRED_MESSAGE,
        );
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });

    it("does not hide a rate limit behind the fallback", async () => {
        mocks.guardedFetch.mockResolvedValue(new Response("", { status: 429 }));
        const error = await searchIndianKanoonCaseLaw({
            query: "q",
            apiToken: "t",
            firecrawlKey: "fc",
        }).catch((e: unknown) => e);
        expect((error as IndianKanoonError).kind).toBe("rate_limit");
        expect(mocks.firecrawlSearch).not.toHaveBeenCalled();
    });

    it("reports a failed web search as unavailable", async () => {
        mocks.firecrawlSearch.mockRejectedValue(new Error("boom api key sk-1"));
        const error = await searchIndianKanoonCaseLaw({
            query: "q",
            firecrawlKey: "fc",
        }).catch((e: unknown) => e);
        expect((error as IndianKanoonError).kind).toBe("unavailable");
        expect((error as Error).message).not.toContain("sk-1");
    });
});

describe("parseIndianKanoonTid", () => {
    it.each([
        ["https://indiankanoon.org/doc/1234/", 1234],
        ["http://indiankanoon.org/doc/1234", 1234],
        ["https://www.indiankanoon.org/doc/77/", 77],
        ["https://indiankanoon.org/docfragment/9/?formInput=x", 9],
    ])("reads %s", (url, tid) => {
        expect(parseIndianKanoonTid(url)).toBe(tid);
    });

    it.each([
        "https://indiankanoon.org.evil.example/doc/1/",
        "https://evilindiankanoon.org/doc/1/",
        "https://example.com/doc/1/",
        "https://indiankanoon.org/search/?formInput=x",
        "https://indiankanoon.org/doc/abc/",
        "ftp://indiankanoon.org/doc/1/",
        "not a url",
    ])("rejects %s", (url) => {
        expect(parseIndianKanoonTid(url)).toBeNull();
    });
});

describe("review fixes", () => {
    it("does not match SCC 1 against SCC 11", async () => {
        mocks.guardedFetch.mockResolvedValue(
            json({ docs: [doc(1, { title: "X, (2017) 10 SCC 11", headline: "(2017) 10 SCC 12" })] }),
        );
        const result = (await verifyIndianKanoonCitations({
            citations: ["(2017) 10 SCC 1"],
            apiToken: "t",
        })) as { results: { status: string }[] };
        expect(result.results[0].status).toBe("not_found");
    });

    it("drops unclosed script and style bodies", () => {
        expect(indianKanoonHtmlToText("a<script>secret")).toBe("a");
        expect(indianKanoonHtmlToText("a<STYLE>p{}b")).toBe("a");
        expect(indianKanoonHtmlToText("a<!-- hidden")).toBe("a");
    });

    it("converts large malformed input in linear time", () => {
        for (const piece of ["<script", "<!--", "<", "<a ", "<style>"]) {
            const started = performance.now();
            indianKanoonHtmlToText(piece.repeat(50_000));
            expect(performance.now() - started).toBeLessThan(200);
        }
    });

    it("rejects non-positive ids without a request and floors before de-duplicating", async () => {
        for (const clusterId of [-5, 0, 0.5]) {
            expect(await getIndianKanoonCaseOpinions({ clusterId, apiToken: "t" })).toEqual({
                error: "clusterId is required.",
            });
        }
        expect(mocks.guardedFetch).not.toHaveBeenCalled();
        mocks.guardedFetch.mockResolvedValue(json({ doc: "ok" }));
        const result = (await getIndianKanoonCases({
            clusterIds: [5, 5.7],
            apiToken: "t",
        })) as { cases: { clusterId: number }[] };
        expect(result.cases.map((c) => c.clusterId)).toEqual([5]);
        expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    });

    it("sends the web search no Indian Kanoon operators", async () => {
        mocks.firecrawlSearch.mockResolvedValue([]);
        await searchIndianKanoonCaseLaw({
            query: "privacy",
            court: "supremecourt",
            filedAfter: "2017-01-02",
            firecrawlKey: "fc",
        });
        expect(mocks.firecrawlSearch.mock.calls[0][0]).toBe("site:indiankanoon.org privacy");
    });
});
