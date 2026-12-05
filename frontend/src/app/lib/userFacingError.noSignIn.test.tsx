import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewportUI, clearToasts } from "@pandian/ui";
import { PandianApiError } from "./pandianApi";

// Single-user local mode has no sign-in page. A session-expired style
// failure must still be shown, but nothing in it may navigate anywhere.

vi.mock("@/app/lib/errorReporting", () => ({
    reportError: vi.fn(),
    isReported: vi.fn(() => false),
    reportApiFailure: vi.fn(),
    reportNetworkFailure: vi.fn(),
    setReportingUser: vi.fn(),
    scrubEvent: vi.fn(),
}));
import { describeError, notifyError } from "./userFacingError";

const REMOVED_AUTH = /(^|\/\/[^/]+)\/(login|signup|setup|forgot-password|reset-password|verify-mfa|auth\/callback)(?=$|[/?#])/;

const SESSION_FAILURES: Array<[string, () => unknown]> = [
    ["a bare 401", () => new PandianApiError({ status: 401, message: "no" })],
    ["session_expired", () => new PandianApiError({ status: 401, message: "expired", code: "session_expired" })],
    ["authentication_failed", () => new PandianApiError({ status: 401, message: "bad", code: "authentication_failed" })],
    ["cookie_session_required", () => new PandianApiError({ status: 401, message: "cookie", code: "cookie_session_required" })],
    ["session_expired on a 403", () => new PandianApiError({ status: 403, message: "x", code: "session_expired" })],
];

describe("session-expired failures in single-user mode", () => {
    const original = window.location;
    let assign: ReturnType<typeof vi.fn>;

    function setPath(pathname: string, search = "") {
        assign = vi.fn();
        Object.defineProperty(window, "location", {
            configurable: true,
            writable: true,
            value: {
                ...original,
                href: `https://app.test${pathname}${search}`,
                pathname,
                search,
                assign,
                replace: assign,
            },
        });
    }

    beforeEach(() => {
        clearToasts();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setPath("/assistant");
    });
    afterEach(() => {
        clearToasts();
        vi.restoreAllMocks();
        Object.defineProperty(window, "location", { configurable: true, writable: true, value: original });
    });

    it.each(SESSION_FAILURES)("%s is classified as unauthenticated", (_name, make) => {
        expect(describeError(make())?.kind).toBe("unauthenticated");
    });

    it.each(SESSION_FAILURES)("%s shows a message with no Sign in action and no link to a removed page", (_name, make) => {
        render(<ToastViewportUI />);
        act(() => {
            notifyError(make(), { action: "load your projects" });
        });
        const alert = screen.getByRole("alert");
        expect(alert).toBeVisible();
        expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
        expect(screen.queryByRole("link", { name: /sign in/i })).toBeNull();
        for (const link of screen.queryAllByRole("link")) {
            expect(link.getAttribute("href") ?? "", link.textContent ?? "").not.toMatch(REMOVED_AUTH);
        }
        // Clicking every control in the toast never navigates.
        for (const button of screen.queryAllByRole("button")) {
            if (/dismiss|close/i.test(button.getAttribute("aria-label") ?? button.textContent ?? "")) continue;
            fireEvent.click(button);
        }
        expect(assign).not.toHaveBeenCalled();
    });

    it("offers no Sign in action even with a deep page and query string to return to", () => {
        setPath("/projects/p1/documents/d1", "?tab=versions&x=%2Flogin");
        render(<ToastViewportUI />);
        act(() => {
            notifyError(new PandianApiError({ status: 401, message: "no" }));
        });
        expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
        expect(assign).not.toHaveBeenCalled();
    });

    it("keeps caller-supplied actions and Retry for an unauthenticated failure but adds no Sign in", () => {
        const onOpen = vi.fn();
        render(<ToastViewportUI />);
        act(() => {
            notifyError(new PandianApiError({ status: 401, message: "no" }), {
                actions: [{ label: "Open settings", onClick: onOpen }],
            });
        });
        expect(screen.getByRole("button", { name: "Open settings" })).toBeVisible();
        expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
    });

    it("the unauthenticated description carries no sign-in path", () => {
        // describeError is the pure half; it must not depend on window.
        const described = describeError(new PandianApiError({ status: 401, message: "no" }));
        expect(described?.kind).toBe("unauthenticated");
        expect(JSON.stringify(described)).not.toMatch(/"\/(login|signup|auth\/callback)/);
    });

    it("no longer exports the sign-in route helper", async () => {
        const mod = (await import("./userFacingError")) as Record<string, unknown>;
        expect(mod.isOnAuthRoute).toBeUndefined();
    });
});
