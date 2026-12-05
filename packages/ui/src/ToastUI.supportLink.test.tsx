import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSupportIssueUrl } from "@pandian/client";
import { ToastViewportUI, clearToasts, showToast } from "./ToastUI";

// B1, AC2: "Contact support" now leaves the app for a GitHub issue. The link
// carries the builder's href unchanged, and if it ever opens a new tab it must
// not hand the opener (or the app URL via Referer) to github.com.

describe("ToastUI Contact support link to the issue tracker", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        clearToasts();
    });
    afterEach(() => {
        clearToasts();
        vi.useRealTimers();
    });

    it("renders the pre-filled issue href exactly, with safe new-tab conventions", () => {
        const href = buildSupportIssueUrl(
            {
                kind: "server",
                status: 500,
                code: "internal_error",
                requestId: "req-1",
            },
            { when: new Date("2026-12-06T00:00:00Z") },
        );
        render(<ToastViewportUI />);
        act(() => {
            showToast({ tone: "error", title: "Failed", supportHref: href });
        });
        const link = screen.getByRole("link", { name: "Contact support" });
        expect(link.getAttribute("href")).toBe(href);
        expect(link.getAttribute("href")).toMatch(
            /^https:\/\/github\.com\/vjk7989\/pandian\/issues\/new\?/,
        );
        // A new tab keeps the app state and typed text; it must not hand the
        // opener (or the app URL, as Referer) to github.com.
        expect(link.getAttribute("target")).toBe("_blank");
        const rel = (link.getAttribute("rel") ?? "").split(/\s+/);
        expect(rel).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
    });
});
