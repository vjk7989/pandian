import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantEvent } from "../../shared/types";
import { AssistantMessage } from "../AssistantMessage";
import { internalCaseHref } from "./citationUtils";
import { MarkdownContent } from "./MarkdownContent";

// Case links in an answer: the engine writes `ik-case-<id>`; chats saved
// before the rename carry `us-case-<id>`. Only a well-formed numeric id may
// become a case link; anything else shows as text and never navigates.

type CaseCitation = Extract<AssistantEvent, { type: "case_citation" }>;

const citation = (id: number, url = `https://indiankanoon.org/doc/${id}/`): CaseCitation => ({
    type: "case_citation",
    cluster_id: id,
    case_name: "K.S. Puttaswamy v. Union of India",
    citation: "(2017) 10 SCC 1",
    url,
});

function renderMarkdown(
    text: string,
    citations: CaseCitation[] = [citation(12)],
    onCaseClick?: (c: CaseCitation) => void,
) {
    const map = new Map<string, CaseCitation>();
    for (const c of citations) {
        const key = internalCaseHref(c.cluster_id);
        if (key) map.set(key, c);
    }
    return render(
        <MarkdownContent
            text={text}
            inlineCitationTargets={[]}
            caseCitations={map}
            caseDocuments={new Map()}
            onCaseClick={onCaseClick}
        />,
    );
}

describe("internalCaseHref", () => {
    it.each([
        ["ik-case-12", "ik-case-12"],
        ["us-case-12", "ik-case-12"],
        [12, "ik-case-12"],
    ] as const)("reads %j as %j", (value, key) => {
        expect(internalCaseHref(value)).toBe(key);
    });

    it.each([
        "ik-case-",
        "us-case-",
        "ik-case-abc",
        "ik-case-12/../x",
        "us-case-12?x",
        "ik-case-12#x",
        "ik-case-12 ",
        " ik-case-12",
        "IK-case-12",
        "ik-case--1",
        "ik-case-1.5",
        "xik-case-12",
        "ik-case-12\nus-case-13",
        "https://evil.example/ik-case-12",
        "",
    ])("refuses %j", (value) => {
        expect(internalCaseHref(value)).toBeNull();
    });

    it.each([null, undefined])("refuses %j", (value) => {
        expect(internalCaseHref(value)).toBeNull();
    });

    it.each([Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY])(
        "makes no case key from the number %d",
        (value) => {
            expect(internalCaseHref(value)).toBeNull();
        },
    );
});

describe("case links in an answer", () => {
    it.each(["ik-case-12", "us-case-12"])(
        "opens the case panel for %s",
        (href) => {
            const onCaseClick = vi.fn();
            renderMarkdown(`See [Puttaswamy](${href}).`, [citation(12)], onCaseClick);
            fireEvent.click(screen.getByRole("button", { name: "Puttaswamy" }));
            expect(onCaseClick).toHaveBeenCalledWith(
                expect.objectContaining({ cluster_id: 12 }),
            );
        },
    );

    it.each(["ik-case-12", "us-case-12"])(
        "without a case panel, links %s to the judgment on indiankanoon.org in a new tab",
        (href) => {
            renderMarkdown(`See [Puttaswamy](${href}).`);
            const link = screen.getByRole("link", { name: "Puttaswamy" });
            expect(link).toHaveAttribute("href", "https://indiankanoon.org/doc/12/");
            expect(link).toHaveAttribute("target", "_blank");
            expect(link).toHaveAttribute("rel", "noopener noreferrer");
        },
    );

    it("shows a well-formed link to a case not in this answer as text", () => {
        const { container } = renderMarkdown("See [Unknown](ik-case-99).");
        expect(screen.getByText("Unknown")).toBeVisible();
        expect(container.querySelector("a")).toBeNull();
        expect(screen.queryByRole("button", { name: "Unknown" })).toBeNull();
    });

    it.each([
        "ik-case-",
        "ik-case-abc",
        "ik-case-12/../x",
        "us-case-12?x",
        "ik-case-12abc",
        "IK-case-12",
    ])("renders a malformed case link %j as text, never as a navigation", (href) => {
        const onCaseClick = vi.fn();
        const { container } = renderMarkdown(
            `See [Puttaswamy](${href}).`,
            [citation(12)],
            onCaseClick,
        );
        expect(screen.getByText("Puttaswamy")).toBeVisible();
        expect(screen.queryByRole("button", { name: "Puttaswamy" })).toBeNull();
        for (const a of Array.from(container.querySelectorAll("a"))) {
            expect(a.getAttribute("href")).not.toContain("case-");
        }
    });

    it("never lets a javascript: target through as a case link", () => {
        const { container } = renderMarkdown("[x](javascript:alert(1)) and [y](ik-case-12)");
        for (const a of Array.from(container.querySelectorAll("a"))) {
            expect(a.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
        }
        expect(screen.getByRole("link", { name: "y" })).toHaveAttribute(
            "href",
            "https://indiankanoon.org/doc/12/",
        );
    });
});

describe("a saved chat with old us-case links", () => {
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

    it("renders each legacy link as a link to its judgment", () => {
        render(
            <AssistantMessage
                events={[
                    citation(12),
                    citation(34),
                    {
                        type: "content",
                        text: "Privacy is a right: [Puttaswamy](us-case-12); see also [Maneka](us-case-34) and [new](ik-case-12).",
                    },
                ]}
            />,
        );
        expect(screen.getByRole("link", { name: "Puttaswamy" })).toHaveAttribute(
            "href",
            "https://indiankanoon.org/doc/12/",
        );
        expect(screen.getByRole("link", { name: "Maneka" })).toHaveAttribute(
            "href",
            "https://indiankanoon.org/doc/34/",
        );
        expect(screen.getByRole("link", { name: "new" })).toHaveAttribute(
            "href",
            "https://indiankanoon.org/doc/12/",
        );
        expect(document.body.innerHTML).not.toMatch(/href="(us|ik)-case-/);
    });
});
