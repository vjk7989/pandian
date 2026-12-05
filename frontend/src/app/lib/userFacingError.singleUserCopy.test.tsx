import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewportUI, clearToasts } from "@pandian/ui";
import { PandianApiError } from "./pandianApi";

// Single-user local mode: no web copy may tell the user to sign in (AC4).
// userFacingError.noSignIn.test.tsx covers the actions in a session-expired
// notice; this covers its words. AuthContext already says "Reload Pandian
// to continue" for the same failure, so the notice should not disagree.

vi.mock("@/app/lib/errorReporting", () => ({
    reportError: vi.fn(),
    isReported: vi.fn(() => false),
    reportApiFailure: vi.fn(),
    reportNetworkFailure: vi.fn(),
    setReportingUser: vi.fn(),
    scrubEvent: vi.fn(),
}));
import { describeError, notifyError } from "./userFacingError";

const SIGN_IN = /sign[\s-]*in|log[\s-]*in|password/i;

const SESSION_FAILURES: Array<[string, () => unknown]> = [
    // The API client's own message for a body-less 401.
    ["a body-less 401", () => new PandianApiError({ status: 401, message: "API error: 401" })],
    ["a 401 with no message", () => new PandianApiError({ status: 401, message: "" })],
    ["a duck-typed 401", () => ({ status: 401 })],
];

describe("session failure copy in single-user mode", () => {
    beforeEach(() => {
        clearToasts();
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
        clearToasts();
        vi.restoreAllMocks();
    });

    it.each(SESSION_FAILURES)("%s: the described title and message never say to sign in", (_name, make) => {
        const described = describeError(make());
        expect(described.title).not.toMatch(SIGN_IN);
        expect(described.message).not.toMatch(SIGN_IN);
    });

    it.each(SESSION_FAILURES)("%s: the notice never says to sign in", (_name, make) => {
        render(<ToastViewportUI />);
        act(() => {
            notifyError(make(), { action: "load your projects" });
        });
        expect(screen.getByRole("alert").textContent ?? "").not.toMatch(SIGN_IN);
    });
});
