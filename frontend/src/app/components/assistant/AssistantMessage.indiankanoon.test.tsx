import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantMessage } from "./AssistantMessage";
import type { AssistantEvent } from "../shared/types";

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            disconnect() {}
            unobserve() {}
        },
    );
});
afterEach(() => vi.unstubAllGlobals());

// A streaming message shows its steps without the collapsed timeline.
const show = (events: AssistantEvent[]) =>
    render(<AssistantMessage isStreaming events={events} />);

describe("Indian Kanoon activity", () => {
    it("shows each search result with court, date and citation count, linked to indiankanoon.org", () => {
        show([
            {
                type: "indiankanoon_search_case_law",
                query: "privacy",
                result_count: 1,
                results: [
                    {
                        cluster_id: 1234,
                        case_name: "K.S. Puttaswamy v. Union of India",
                        court: "Supreme Court of India",
                        date: "24/08/2017",
                        citation_count: 3,
                        url: "https://indiankanoon.org/doc/1234/",
                    },
                ],
            },
        ]);
        fireEvent.click(screen.getByRole("button", { name: /Searched case law/ }));
        const link = screen.getByRole("link", { name: /Puttaswamy/ });
        expect(link.getAttribute("href")).toBe("https://indiankanoon.org/doc/1234/");
        expect(
            screen.getByText("Supreme Court of India · 24/08/2017 · Cited 3 times"),
        ).toBeVisible();
    });

    it("marks results found only by web search as less authoritative", () => {
        show([
            {
                type: "indiankanoon_search_case_law",
                query: "privacy",
                result_count: 1,
                source: "web_search",
                results: [
                    {
                        cluster_id: 9,
                        case_name: "A v B",
                        court: null,
                        date: null,
                        citation_count: null,
                        url: "https://indiankanoon.org/doc/9/",
                    },
                ],
            },
        ]);
        fireEvent.click(screen.getByRole("button", { name: /Searched case law/ }));
        expect(screen.getByText("Web search result, less authoritative")).toBeVisible();
    });

    it("shows court and DD/MM/YYYY date for fetched cases", () => {
        show([
            {
                type: "indiankanoon_get_cases",
                cluster_ids: [7],
                case_count: 1,
                cases: [
                    {
                        cluster_id: 7,
                        case_name: "A v B",
                        citation: "(2017) 10 SCC 1",
                        court: "Delhi High Court",
                        dateFiled: "2019-03-04",
                        url: "https://indiankanoon.org/doc/7/",
                    },
                ],
            },
        ]);
        fireEvent.click(screen.getByRole("button", { name: /Fetched 1 case/ }));
        expect(screen.getByText("Delhi High Court · 04/03/2019")).toBeVisible();
    });

    it.each([
        ["ok", "Verified"],
        ["ambiguous", "Ambiguous: several judgments may match"],
        ["not_found", "Not found"],
        ["invalid", "Not an Indian citation"],
        ["web_match", "Web match, less authoritative"],
    ] as const)("renders a %s citation as plain text %j", (status, text) => {
        show([
            {
                type: "indiankanoon_verify_citations",
                citation_count: 1,
                match_count: status === "ok" || status === "web_match" ? 1 : 0,
                results: [{ citation: "(2017) 10 SCC 1", status }],
            },
        ]);
        fireEvent.click(screen.getByRole("button", { name: /Verified 1 citation/ }));
        expect(screen.getByText(text)).toBeVisible();
        expect(screen.getByText("(2017) 10 SCC 1")).toBeVisible();
    });

    it("shows a verified match's judgment and the repealed sections with their replacements", () => {
        show([
            {
                type: "indiankanoon_verify_citations",
                citation_count: 1,
                match_count: 1,
                document_name: "brief.docx",
                results: [
                    {
                        citation: "(2017) 10 SCC 1",
                        status: "ok",
                        case_name: "Puttaswamy",
                        court: "Supreme Court of India",
                        date: "24/08/2017",
                        url: "https://indiankanoon.org/doc/1/",
                    },
                ],
                repealed_sections: [
                    { text: "Section 302 IPC", act: "IPC", section: "302", new_act: "BNS", new_section: "103(1)" },
                    { text: "Section 999 CrPC", act: "CrPC", section: "999", new_act: null, new_section: null },
                ],
            },
        ]);
        fireEvent.click(screen.getByRole("button", { name: /Checked 1 citation in brief.docx/ }));
        expect(screen.getByText("Puttaswamy, Supreme Court of India · 24/08/2017")).toBeVisible();
        expect(screen.getByText("Repealed: now Section 103(1) BNS")).toBeVisible();
        expect(screen.getByText("Section 302 IPC")).toBeVisible();
        expect(screen.getByText("Repealed CrPC section; no mapping found")).toBeVisible();
    });

    it.each([
        ["exact", "Exact match"],
        ["close", "Close match"],
        ["not_found", "Not found in the judgment"],
    ] as const)("shows a %s passage comparison as %j with the judgment's excerpt", (found, text) => {
        show([
            {
                type: "indiankanoon_compare_passage",
                found,
                case_name: "Puttaswamy",
                court: "Supreme Court of India",
                date: "24/08/2017",
                ...(found === "not_found" ? {} : { excerpt: "privacy is a fundamental right" }),
            },
        ]);
        expect(screen.getByText("Compared passage")).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: /Compared passage/ }));
        expect(screen.getByText(new RegExp(text))).toBeVisible();
        if (found !== "not_found") {
            expect(screen.getByText("“privacy is a fundamental right”")).toBeVisible();
        } else {
            expect(screen.queryByText(/“/)).toBeNull();
        }
    });

    it("says a failed comparison failed, with the message and no result", () => {
        show([{ type: "indiankanoon_compare_passage", error: "Indian Kanoon is unavailable right now. Try again later." }]);
        expect(screen.getByText("Passage comparison failed")).toBeVisible();
        expect(screen.getByText(/unavailable right now/)).toBeVisible();
    });
});
