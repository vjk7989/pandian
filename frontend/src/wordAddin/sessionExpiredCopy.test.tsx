/**
 * Single-user local mode (A5), AC3: a 401 during use reads "Session
 * unavailable" / "Reload Pandian to continue." in both clients, from the one
 * table in packages/client, and offers no sign-in action.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewportUI, clearToasts } from "@pandian/ui";
import { describeError as describeShared } from "@pandian/client";

vi.mock("@sentry/react", () => ({
    isEnabled: () => true,
    init: vi.fn(),
    captureException: vi.fn(() => "exc-1"),
    captureMessage: vi.fn(() => "msg-1"),
    setUser: vi.fn(),
    getCurrentScope: vi.fn(),
    captureConsoleIntegration: vi.fn(() => ({ name: "CaptureConsole" })),
    ErrorBoundary: () => null,
    withScope: (cb: (scope: unknown) => unknown) =>
        cb({ setLevel: vi.fn(), setTag: vi.fn(), setExtra: vi.fn(), setFingerprint: vi.fn(), setContext: vi.fn() }),
}));

vi.mock("@/app/lib/errorReporting", () => ({
    reportError: vi.fn(),
    isReported: vi.fn(() => false),
    reportApiFailure: vi.fn(),
    reportNetworkFailure: vi.fn(),
    setReportingUser: vi.fn(),
    scrubEvent: vi.fn(),
}));

import {
    describeError as describeWeb,
    notifyError as notifyWeb,
} from "@/app/lib/userFacingError";
import { PandianApiError as WebApiError } from "@/app/lib/pandianApi";
import { PandianApiError as AddinApiError } from "../../../word-addin/src/taskpane/api/client";
import {
    notifyError as notifyAddin,
    notifySessionExpired,
    userMessage as addinUserMessage,
} from "../../../word-addin/src/taskpane/lib/notify";
import { SESSION_EXPIRED_MESSAGE } from "../../../word-addin/src/taskpane/lib/sessionRefresh";

const TITLE = "Session unavailable";
const MESSAGE = "Reload Pandian to continue.";
const SIGN_IN = /\b(sign|log)(g?ed|g?ing)?[\s-]*(back[\s-]*)?(in|out)\b|password|login/i;

const LOCAL_USER = { id: "local", email: "local@pandian.local", pendingEmail: null, createdWithGoogle: false };

beforeEach(() => {
    clearToasts();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the shared 401 copy", () => {
    it("packages/client describes a bare 401 as Session unavailable / Reload Pandian to continue.", () => {
        const described = describeShared({ status: 401 });
        expect(described.kind).toBe("unauthenticated");
        expect(described.title).toBe(TITLE);
        expect(described.message).toBe(MESSAGE);
        expect(described.retryable).toBe(false);
    });

    it("each 401 code the server emits maps to the same copy", () => {
        for (const code of ["authentication_failed", "session_expired", "cookie_session_required"]) {
            const described = describeShared({ code });
            expect(described.kind, code).toBe("unauthenticated");
            expect(described.message, code).toBe(MESSAGE);
        }
    });

    it("the add-in's session-expired sentence equals the shared one", () => {
        expect(SESSION_EXPIRED_MESSAGE).toBe(describeShared({ status: 401 }).message);
    });
});

describe("web: a 401 during use", () => {
    it.each([
        ["a body-less 401", () => new WebApiError({ status: 401, message: "API error: 401" })],
        ["a duck-typed 401", () => ({ status: 401 })],
        ["a session_expired code", () => ({ code: "session_expired" })],
    ])("%s reads the shared copy", (_name, make) => {
        const described = describeWeb(make());
        expect(described.title).toBe(TITLE);
        expect(described.message).toBe(MESSAGE);
    });

    it.each([
        // backend/src/middleware/auth.ts answers 401 with these details.
        "Invalid or expired session",
        "Missing auth session",
    ])("a 401 whose body says %j still reads the shared copy (no raw auth detail)", (detail) => {
        const described = describeWeb(new WebApiError({ status: 401, message: detail }));
        expect(described.kind).toBe("unauthenticated");
        expect(described.message).toBe(MESSAGE);
    });

    it("the notice offers no sign-in action and names no sign-in", () => {
        render(<ToastViewportUI />);
        act(() => {
            notifyWeb(new WebApiError({ status: 401, message: "API error: 401" }));
        });
        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(TITLE);
        expect(alert).toHaveTextContent(MESSAGE);
        expect(alert.textContent ?? "").not.toMatch(SIGN_IN);
        expect(screen.queryByRole("button", { name: SIGN_IN })).toBeNull();
        expect(screen.queryByRole("link", { name: SIGN_IN })).toBeNull();
    });
});

describe("add-in: a 401 during use", () => {
    it("the session-expired toast shows the shared copy and no action", () => {
        render(<ToastViewportUI />);
        act(() => notifySessionExpired());
        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(TITLE);
        expect(alert).toHaveTextContent(MESSAGE);
        expect(screen.queryAllByRole("button").filter((b) => SIGN_IN.test(b.textContent ?? ""))).toEqual([]);
    });

    it("an unhandled 401 shown by notifyError reads the shared copy with no sign-in action", () => {
        render(<ToastViewportUI />);
        act(() => {
            notifyAddin(new AddinApiError({ status: 401, message: "API error: 401" }));
        });
        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(MESSAGE);
        expect(alert.textContent ?? "").not.toMatch(SIGN_IN);
    });

    it("a 401 whose body says \"Invalid or expired session\" reads the shared copy inline", () => {
        expect(addinUserMessage(new AddinApiError({ status: 401, message: "Invalid or expired session" }))).toBe(MESSAGE);
    });

    it("an API call that 401s and whose session re-check 401s ends the session, toasts the shared copy once, and throws an error worded the same", async () => {
        vi.resetModules();
        const session = await import("../../../word-addin/src/taskpane/auth/session");
        const api = await import("../../../word-addin/src/taskpane/api/pandianApi");
        const notify = await import("../../../word-addin/src/taskpane/lib/notify");
        const ui = await import("@pandian/ui");
        render(<ui.ToastViewportUI />);

        let sessionAlive = true;
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith("/auth/session")) {
                return sessionAlive
                    ? new Response(JSON.stringify({ user: LOCAL_USER }), { status: 200 })
                    : new Response(JSON.stringify({ detail: "Invalid or expired session" }), { status: 401 });
            }
            return new Response(JSON.stringify({ detail: "Invalid or expired session" }), { status: 401 });
        }));
        await session.retrySession();
        expect(session.getSessionState().user).toEqual(LOCAL_USER);

        sessionAlive = false;
        let thrown: unknown;
        await act(async () => {
            thrown = await api.getApiKeyStatus().then(() => null, (error: unknown) => error);
        });

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as { code?: string }).code).toBe("session_expired");
        expect(notify.userMessage(thrown)).toBe(MESSAGE);
        expect(session.getSessionState()).toEqual({ user: null, loading: false, error: null });

        // The screen's own notice is suppressed: one toast, the shared copy.
        act(() => {
            notify.notifyError(thrown, { action: "load your API keys" });
        });
        await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(TITLE);
        expect(alert).toHaveTextContent(MESSAGE);
        expect(alert.textContent ?? "").not.toMatch(/Invalid or expired session/);
        expect(alert.textContent ?? "").not.toMatch(SIGN_IN);
    });

    it("chat send: a 401 on /word-chat whose re-check 401s yields the shared copy", async () => {
        vi.resetModules();
        const session = await import("../../../word-addin/src/taskpane/auth/session");
        const api = await import("../../../word-addin/src/taskpane/api/pandianApi");
        const client = await import("../../../word-addin/src/taskpane/api/client");
        const notify = await import("../../../word-addin/src/taskpane/lib/notify");

        let sessionAlive = true;
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith("/auth/session") && sessionAlive) {
                return new Response(JSON.stringify({ user: LOCAL_USER }), { status: 200 });
            }
            return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });
        }));
        await session.retrySession();
        sessionAlive = false;

        const response = await api.streamWordChat({
            messages: [{ role: "user", content: "hi" }],
            document_id: "doc-1",
            document_name: "Doc.docx",
            storage: "local",
            edit_apply_mode: "direct",
        });
        expect(response.status).toBe(401);
        const error = await client.responseError(response, undefined, "POST", "word_chat.turn");
        expect(notify.userMessage(error)).toBe(MESSAGE);
        expect(notify.userMessage(error)).not.toMatch(/Not authenticated/);
        expect(session.getSessionState().user).toBeNull();
    });
});
