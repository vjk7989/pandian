import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "./AssistantMessage";
import type { AssistantEvent } from "../shared/types";

// Edge cases for how Indian Kanoon activity renders in a chat: odd or missing
// values from the wire, hostile titles, non-Latin titles, dates under a US
// browser locale, and which rows may link to a judgment.

const RealDateTimeFormat = Intl.DateTimeFormat;
const realToLocaleDateString = Date.prototype.toLocaleDateString;

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            disconnect() {}
            unobserve() {}
        },
    );
    // Pretend the browser is en-US, so any locale-less date formatting would
    // come out month-first.
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
    ) {
        return new RealDateTimeFormat(locales ?? "en-US", options);
    } as unknown as typeof Intl.DateTimeFormat);
    vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
        this: Date,
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
    ) {
        return realToLocaleDateString.call(this, locales ?? "en-US", options);
    });
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const show = (events: AssistantEvent[]) =>
    render(<AssistantMessage isStreaming events={events} />);

const open = (name: RegExp) =>
    fireEvent.click(screen.getByRole("button", { name }));

/** Text that would mean a missing value leaked into the UI. */
const LEAKS = /\bnull\b|\bundefined\b|Invalid Date|\bNaN\b|Cited\s+(undefined|null|NaN)/;

type SearchResult = NonNullable<
    Extract<AssistantEvent, { type: "indiankanoon_search_case_law" }>["results"]
>[number];

const searchEvent = (
    results: SearchResult[],
    extra: Partial<Extract<AssistantEvent, { type: "indiankanoon_search_case_law" }>> = {},
): AssistantEvent => ({
    type: "indiankanoon_search_case_law",
    query: "privacy",
    result_count: results.length,
    results,
    ...extra,
});

const result = (overrides: Partial<SearchResult> = {}): SearchResult => ({
    cluster_id: 1234,
    case_name: "K.S. Puttaswamy v. Union of India",
    court: "Supreme Court of India",
    date: "24/08/2017",
    citation_count: 3,
    url: "https://indiankanoon.org/doc/1234/",
    ...overrides,
});

describe("search results: values from the wire", () => {
    it("renders a title carrying HTML or script as text, creating no element", () => {
        const hostile = `<img src=x onerror="alert(1)"><script>alert(2)</script>State v. <b>X</b>`;
        const { container } = show([searchEvent([result({ case_name: hostile })])]);
        open(/Searched case law/);
        expect(screen.getByRole("link", { name: hostile })).toBeVisible();
        expect(container.querySelector("img, script, b")).toBeNull();
    });

    it("shows no court, date or count line, and no placeholder text, when all are missing", () => {
        const { container } = show([
            searchEvent([result({ court: null, date: null, citation_count: null })]),
        ]);
        open(/Searched case law/);
        expect(screen.getByRole("link", { name: /Puttaswamy/ })).toBeVisible();
        expect(container.textContent).not.toMatch(LEAKS);
        expect(container.textContent).not.toMatch(/Cited/);
        expect(container.textContent).not.toMatch(/ · /);
    });

    it("falls back to the link itself when the title is missing", () => {
        const { container } = show([searchEvent([result({ case_name: null })])]);
        open(/Searched case law/);
        expect(
            screen.getByRole("link", { name: "https://indiankanoon.org/doc/1234/" }),
        ).toBeVisible();
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it.each([
        [0, "Cited 0 times"],
        [1, "Cited 1 time"],
        [2, "Cited 2 times"],
        [123456, "Cited 123456 times"],
    ])("words a citation count of %i as %j", (count, text) => {
        show([searchEvent([result({ court: null, date: null, citation_count: count })])]);
        open(/Searched case law/);
        expect(screen.getByText(text)).toBeVisible();
    });

    it("shows a Devanagari title exactly as sent", () => {
        const title = "राज्य बनाम मोहन लाल — उच्चतम न्यायालय";
        show([searchEvent([result({ case_name: title })])]);
        open(/Searched case law/);
        expect(screen.getByRole("link", { name: title })).toBeVisible();
    });

    it("lets a very long unbroken title wrap inside its row", () => {
        const title = "A".repeat(600);
        show([searchEvent([result({ case_name: title })])]);
        open(/Searched case law/);
        const link = screen.getByRole("link", { name: title });
        expect(link.closest(".break-words, [class*='overflow-wrap']")).not.toBeNull();
    });

    it("keeps a search result's DD/MM/YYYY date as it is under an en-US browser", () => {
        show([searchEvent([result({ citation_count: null })])]);
        open(/Searched case law/);
        expect(screen.getByText("Supreme Court of India · 24/08/2017")).toBeVisible();
    });

    it("links each result to the indiankanoon.org judgment in a new tab", () => {
        show([searchEvent([result({ cluster_id: 7, url: "https://indiankanoon.org/doc/7/" })])]);
        open(/Searched case law/);
        const link = screen.getByRole("link", { name: /Puttaswamy/ });
        expect(link).toHaveAttribute("href", "https://indiankanoon.org/doc/7/");
        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel") ?? "").toMatch(/noreferrer/);
    });

    it("never turns a javascript: url into a live link", () => {
        const { container } = show([
            searchEvent([result({ url: "javascript:alert(document.cookie)" })]),
        ]);
        open(/Searched case law/);
        // React 19 swaps a javascript: href for one that only throws; the
        // payload itself must never be the link target.
        for (const a of Array.from(container.querySelectorAll("a"))) {
            expect(a.getAttribute("href") ?? "").not.toContain("document.cookie");
        }
    });

    it("has no broken judgment link: no /doc/NaN/, /doc/undefined/ or /doc/null/", () => {
        const { container } = show([
            searchEvent([result(), result({ cluster_id: 99, url: "https://indiankanoon.org/doc/99/" })]),
        ]);
        open(/Searched case law/);
        for (const a of Array.from(container.querySelectorAll("a"))) {
            expect(a.getAttribute("href")).toMatch(/^https:\/\/indiankanoon\.org\/doc\/[1-9]\d*\/$/);
        }
    });
});

describe("fetched cases", () => {
    it.each([
        ["2019-03-04", "04/03/2019"],
        ["2019-03-04T00:00:00.000Z", "04/03/2019"],
        ["1950-01-26", "26/01/1950"],
        ["2024-12-31", "31/12/2024"],
    ])("writes %s as %s under an en-US browser", (iso, shown) => {
        show([
            {
                type: "indiankanoon_get_cases",
                cluster_ids: [7],
                case_count: 1,
                cases: [
                    {
                        cluster_id: 7,
                        case_name: "A v B",
                        citation: null,
                        court: "Delhi High Court",
                        dateFiled: iso,
                        url: "https://indiankanoon.org/doc/7/",
                    },
                ],
            },
        ]);
        open(/Fetched 1 case/);
        expect(screen.getByText(`Delhi High Court · ${shown}`)).toBeVisible();
    });

    it("shows no detail line and no placeholder text when court and date are missing", () => {
        const { container } = show([
            {
                type: "indiankanoon_get_cases",
                cluster_ids: [7],
                case_count: 1,
                cases: [
                    {
                        cluster_id: 7,
                        case_name: "A v B",
                        citation: null,
                        court: null,
                        dateFiled: null,
                        url: "https://indiankanoon.org/doc/7/",
                    },
                ],
            },
        ]);
        open(/Fetched 1 case/);
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it("names an unresolved id as a case, not a US opinion cluster", () => {
        const { container } = show([
            { type: "indiankanoon_get_cases", cluster_ids: [7], case_count: 1 },
        ]);
        open(/Fetched 1 case/);
        expect(screen.getByText("Case 7")).toBeVisible();
        expect(container.textContent).not.toMatch(/cluster|opinion/i);
    });
});

type VerifyResult = NonNullable<
    Extract<AssistantEvent, { type: "indiankanoon_verify_citations" }>["results"]
>[number];

const verifyEvent = (
    results: VerifyResult[],
    extra: Partial<Extract<AssistantEvent, { type: "indiankanoon_verify_citations" }>> = {},
): AssistantEvent => ({
    type: "indiankanoon_verify_citations",
    citation_count: results.length,
    match_count: results.filter((r) => r.status === "ok" || r.status === "web_match").length,
    results,
    ...extra,
});

describe("verified citations", () => {
    it("shows every status label once, in plain text, not as a pill", () => {
        const { container } = show([
            verifyEvent([
                { citation: "C1", status: "ok", url: "https://indiankanoon.org/doc/1/" },
                { citation: "C2", status: "ambiguous" },
                { citation: "C3", status: "not_found" },
                { citation: "C4", status: "invalid" },
                { citation: "C5", status: "web_match", url: "https://indiankanoon.org/doc/5/" },
            ]),
        ]);
        open(/Verified 5 citations/);
        for (const label of [
            "Verified",
            "Ambiguous: several judgments may match",
            "Not found",
            "Not an Indian citation",
            "Web match, less authoritative",
        ]) {
            const el = screen.getByText(label);
            expect(el).toBeVisible();
            expect(el.className).not.toMatch(/rounded-full/);
        }
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it("links only the verified and web-matched rows", () => {
        show([
            verifyEvent([
                { citation: "C1", status: "ok", url: "https://indiankanoon.org/doc/1/" },
                { citation: "C2", status: "ambiguous" },
                { citation: "C3", status: "not_found" },
                { citation: "C4", status: "invalid" },
                { citation: "C5", status: "web_match", url: "https://indiankanoon.org/doc/5/" },
            ]),
        ]);
        open(/Verified 5 citations/);
        const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
        expect(hrefs.sort()).toEqual([
            "https://indiankanoon.org/doc/1/",
            "https://indiankanoon.org/doc/5/",
        ]);
        expect(screen.getByText("C2").closest("a")).toBeNull();
        expect(screen.getByText("C3").closest("a")).toBeNull();
        expect(screen.getByText("C4").closest("a")).toBeNull();
    });

    it.each(["ambiguous", "not_found", "invalid"] as const)(
        "does not link a %s row even if a url reaches the client",
        (status) => {
            show([
                verifyEvent([
                    { citation: "C9", status, url: "https://indiankanoon.org/doc/9/" },
                ]),
            ]);
            open(/Verified 1 citation/);
            expect(screen.queryByRole("link")).toBeNull();
        },
    );

    it("shows a verified row's judgment with no placeholder text when court and date are missing", () => {
        const { container } = show([
            verifyEvent([
                {
                    citation: "(2017) 10 SCC 1",
                    status: "ok",
                    case_name: "Puttaswamy",
                    court: null,
                    date: null,
                    url: "https://indiankanoon.org/doc/1/",
                },
            ]),
        ]);
        open(/Verified 1 citation/);
        expect(screen.getByText("Puttaswamy")).toBeVisible();
        expect(container.textContent).not.toMatch(LEAKS);
        expect(container.textContent).not.toMatch(/Puttaswamy, $/m);
    });

    it.each([
        ["no replacement at all", { new_act: null, new_section: null }],
        ["an act but no section", { new_act: "BNS", new_section: null }],
        ["a section but no act", { new_act: null, new_section: "103(1)" }],
        ["fields absent", {}],
    ])("says a repealed section with %s has no mapping, without placeholder text", (_label, replacement) => {
        const { container } = show([
            verifyEvent([], {
                document_name: "brief.docx",
                repealed_sections: [
                    { text: "Section 302 IPC", act: "IPC", section: "302", ...replacement },
                ],
            }),
        ]);
        open(/Checked 0 citations in brief.docx/);
        expect(screen.getByText("Repealed IPC section; no mapping found")).toBeVisible();
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it("renders a document name carrying HTML as text", () => {
        const name = `<img src=x onerror=alert(1)>.docx`;
        const { container } = show([
            verifyEvent([{ citation: "C1", status: "not_found" }], { document_name: name }),
        ]);
        expect(screen.getByText(new RegExp(`in ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))).toBeVisible();
        expect(container.querySelector("img")).toBeNull();
    });

    it("still lists the matched cases of a chat saved before results were recorded", () => {
        show([
            { type: "indiankanoon_verify_citations", citation_count: 1, match_count: 1 },
            {
                type: "case_citation",
                cluster_id: 12,
                case_name: "Old Case",
                citation: "(1990) 1 SCC 1",
                url: "https://indiankanoon.org/doc/12/",
            } as AssistantEvent,
        ]);
        open(/Verified 1 citation/);
        expect(screen.getByRole("link", { name: /Old Case/ })).toHaveAttribute(
            "href",
            "https://indiankanoon.org/doc/12/",
        );
    });
});

describe("passage comparisons", () => {
    const compare = (
        extra: Partial<Extract<AssistantEvent, { type: "indiankanoon_compare_passage" }>>,
    ): AssistantEvent => ({ type: "indiankanoon_compare_passage", ...extra });

    it("shows no empty quotation marks for an empty excerpt", () => {
        const { container } = show([
            compare({ found: "exact", case_name: "Puttaswamy", court: null, date: null, excerpt: "" }),
        ]);
        open(/Compared passage/);
        expect(container.textContent).not.toContain("“”");
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it("says a comparison that was not performed was not compared, with the reason and no fake case", () => {
        const reason =
            "The citation could not be matched to a single judgment, so the passage was not compared.";
        const { container } = show([
            compare({ case_name: null, court: null, date: null, message: reason }),
        ]);
        expect(screen.getByText(/Not compared/)).toBeVisible();
        if (screen.queryByRole("button", { name: /Compared passage/ })) {
            open(/Compared passage/);
        }
        expect(screen.getByText(reason)).toBeVisible();
        expect(container.textContent).not.toMatch(LEAKS);
        expect(container.textContent).not.toMatch(/Unknown case/);
        expect(container.textContent).not.toMatch(/Exact match|Close match/);
    });

    it("says a failed comparison failed and shows no match", () => {
        const { container } = show([compare({ error: "passage is too long; compare at most 2000 characters." })]);
        expect(screen.getByText("Passage comparison failed")).toBeVisible();
        expect(container.textContent).not.toMatch(/Exact match|Close match|Not found in the judgment/);
        expect(container.textContent).not.toMatch(LEAKS);
    });

    it("says a stopped comparison stopped, with no result", () => {
        const { container } = show([compare({ interrupted: true })]);
        expect(screen.getByText("Passage comparison stopped")).toBeVisible();
        expect(container.textContent).not.toMatch(/Exact match|Close match|Not compared/);
    });

    it("renders an excerpt carrying HTML as text", () => {
        const { container } = show([
            compare({ found: "close", case_name: "A v B", excerpt: "<script>x()</script>right to privacy" }),
        ]);
        open(/Compared passage/);
        expect(screen.getByText("“<script>x()</script>right to privacy”")).toBeVisible();
        expect(container.querySelector("script")).toBeNull();
    });

    it("shows a Devanagari excerpt exactly", () => {
        const excerpt = "निजता का अधिकार एक मौलिक अधिकार है";
        show([compare({ found: "exact", case_name: "A v B", excerpt })]);
        open(/Compared passage/);
        expect(screen.getByText(`“${excerpt}”`)).toBeVisible();
    });
});

describe("no US-only wording in Indian Kanoon activity", () => {
    it("never mentions opinions, clusters or US courts", () => {
        const { container } = show([
            searchEvent([result()]),
            {
                type: "indiankanoon_read_case",
                cluster_id: 7,
                case_name: "A v B",
                citation: null,
            } as AssistantEvent,
            verifyEvent([{ citation: "C1", status: "ok", url: "https://indiankanoon.org/doc/1/" }]),
        ]);
        for (const button of screen.getAllByRole("button")) fireEvent.click(button);
        expect(container.textContent).not.toMatch(
            /\bopinions?\b|\bcluster\b|U\.S\.|federal|circuit|SCOTUS/i,
        );
    });
});
