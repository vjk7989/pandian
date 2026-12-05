/**
 * The Word add-in's support hand-off, exercised from the frontend test runner.
 *
 * Fail-without-fix: "Contact support" was a `mailto:` anchor in the toast.
 * The add-in's own code says navigation out of the pane
 * is blocked in desktop Word (three separate `openBrowserWindow` helpers said
 * so), so that link did nothing there — and the request id the user needed
 * existed only inside the draft that never opened.
 *
 * The destination is the project's public GitHub issue tracker (SUPPORT_URL),
 * not the web app's /support page, which only explains where to report. These
 * tests pin the address to the shared constant so the two can never drift.
 */
import { describe, expect, it } from "vitest";
import {
    SUPPORT_CLIPBOARD_TOO_MESSAGE,
    SUPPORT_DRAFT_TITLE,
    SUPPORT_URL,
    buildSupportDiagnostics,
    supportHandoffResult,
    type SupportErrorFields,
} from "../../../word-addin/src/taskpane/lib/supportHandoff";

const WHEN = new Date("2026-09-17T10:20:30.000Z");

const SERVER_FAILURE: SupportErrorFields & { title: string; message: string } = {
    title: "Couldn't save the document",
    message: "Something went wrong on our side. Try again.",
    kind: "server",
    status: 500,
    code: "internal_error",
    requestId: "req-abc123",
};

describe("buildSupportDiagnostics", () => {
    it("carries the public notice and the technical lines only", () => {
        expect(
            buildSupportDiagnostics(SERVER_FAILURE, {
                product: "word-addin",
                version: "2.1.0+abc1234",
                when: WHEN,
            }),
        ).toBe(
            [
                "This issue is public. Don't include client names, case details or other confidential information.",
                "",
                "Pandian support details",
                "Request ID: req-abc123",
                "Error code: internal_error",
                "HTTP status: 500",
                "Category: server",
                "Version: 2.1.0+abc1234",
                "Client: word-addin",
                "Time: 2026-09-17T10:20:30.000Z",
            ].join("\n"),
        );
    });

    it("omits the lines it has nothing for", () => {
        const block = buildSupportDiagnostics(
            { kind: "network", status: null, code: null, requestId: null },
            { when: WHEN },
        );
        expect(block).not.toContain("Request ID");
        expect(block).not.toContain("HTTP status");
        expect(block).toContain("Category: network");
    });

    it("carries no message text, page or user agent", () => {
        const block = buildSupportDiagnostics(SERVER_FAILURE, { when: WHEN });
        expect(block).not.toContain(SERVER_FAILURE.title);
        expect(block).not.toContain(SERVER_FAILURE.message);
        expect(block).not.toMatch(/Page:|Browser:|What happened|Message shown/);
    });

    it("is pasteable as-is: plain lines, no URL encoding", () => {
        const block = buildSupportDiagnostics(SERVER_FAILURE, { when: WHEN });
        expect(block).not.toContain("%20");
    });
});

describe("supportHandoffResult", () => {
    const details = "Pandian support details\nRequest ID: req-abc123";

    it("confirms both when the draft opened and the block was copied", () => {
        expect(
            supportHandoffResult({ copied: true, opened: true, details }),
        ).toEqual({
            tone: "success",
            title: SUPPORT_DRAFT_TITLE,
            message: SUPPORT_CLIPBOARD_TOO_MESSAGE,
        });
        // A short headline, with the second fact as its message.
        expect(SUPPORT_DRAFT_TITLE).toBe("Issue draft opened");
        expect(SUPPORT_CLIPBOARD_TOO_MESSAGE).toBe(
            "The support details are also on your clipboard.",
        );
    });

    it("still confirms the draft when the clipboard was refused", () => {
        expect(
            supportHandoffResult({ copied: false, opened: true, details }),
        ).toEqual({ tone: "success", title: SUPPORT_DRAFT_TITLE });
    });

    it("names the tracker when the host would not open the draft", () => {
        const result = supportHandoffResult({
            copied: true,
            opened: false,
            details,
        });
        expect(result).toEqual({
            tone: "info",
            title: "Details copied",
            message: `Paste them into a new issue at ${SUPPORT_URL}.`,
        });
        // The address comes from the shared constant, never a literal.
        expect(result.message).toContain("github.com/vjk7989/pandian/issues");
        expect(result.details).toBeUndefined();
    });

    it("leaves no dead end when the host refuses both", () => {
        // Nothing worked, so the block goes on screen to copy by hand.
        expect(
            supportHandoffResult({ copied: false, opened: false, details }),
        ).toEqual({
            tone: "info",
            title: `Report at ${SUPPORT_URL}`,
            details,
        });
    });

    it("never sends the user to the web support form", () => {
        // The /support page is a static explanation, not a hand-off.
        for (const copied of [true, false]) {
            for (const opened of [true, false]) {
                const result = supportHandoffResult({ copied, opened, details });
                expect(`${result.title} ${result.message ?? ""}`).not.toContain(
                    "/support",
                );
                expect(result.tone).not.toBe("error");
            }
        }
    });
});
