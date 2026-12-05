/**
 * Single-user local mode (A5): the pane's top-level gate. With the local
 * user it opens the task pane directly (no sign-in screen, no sign-out
 * control); without one it offers only "Couldn't reach Pandian" + Retry.
 *
 * The task pane's feature screens are stubbed: this exercises App's gate,
 * the session store behind useAuth, and SessionUnavailable, for real.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const headerProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../../../word-addin/src/taskpane/components/shell/FloatingHeader", async () => {
    const { createElement } = await import("react");
    return {
        FloatingHeader: (props: Record<string, unknown>) => {
            headerProps.push(props);
            return createElement("header", { "data-testid": "task-pane-header" });
        },
    };
});
vi.mock("../../../word-addin/src/taskpane/components/shell/ApiKeyBanner", () => ({ ApiKeyBanner: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/assistant/ChatPanel", async () => {
    const { createElement } = await import("react");
    return { ChatPanel: () => createElement("div", { "data-testid": "chat-panel" }) };
});
vi.mock("../../../word-addin/src/taskpane/components/quick-actions/DocumentActions", () => ({ DocumentActions: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/history/ChatHistoryPage", () => ({ ChatHistoryPage: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/workflows/WorkflowPicker", () => ({ WorkflowPicker: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/workflows/WorkflowDetailsModal", () => ({ WorkflowDetailsModal: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/workflows/NewWorkflowModal", () => ({ NewWorkflowModal: () => null }));
vi.mock("../../../word-addin/src/taskpane/components/settings/SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("../../../word-addin/src/taskpane/lib/wordChatSettings", () => ({
    useWordChatStoragePreference: () => ({ loading: false, mode: "cloud", setMode: vi.fn() }),
    useWordEditApplyMode: () => ({ mode: "direct", setMode: vi.fn() }),
}));
vi.mock("../../../word-addin/src/taskpane/lib/wordDocumentIdentity", () => ({
    useWordDocumentIdentity: () => ({ loading: false, documentId: "doc-1", error: null }),
}));
vi.mock("../../../word-addin/src/taskpane/lib/localWordChats", () => ({ clearLocalWordChats: vi.fn() }));
vi.mock("../../../word-addin/src/taskpane/lib/addinWorkspace", () => ({
    AddinWorkspaceProvider: ({ children }: { children: React.ReactNode }) => children,
    useAddinWorkspace: () => ({ workspaceId: "personal", ready: true }),
}));

import { SessionUnavailable } from "../../../word-addin/src/taskpane/auth/SessionUnavailable";

type SessionModule = typeof import("../../../word-addin/src/taskpane/auth/session");

const LOCAL_USER = {
    id: "local",
    email: "local@pandian.local",
    pendingEmail: null,
    createdWithGoogle: false,
};

const SIGN_IN = /\b(sign|log)(g?ed|g?ing)?[\s-]*(back[\s-]*)?(in|out)\b|password|google|oauth/i;

function userResponse(user: unknown = LOCAL_USER): Response {
    return new Response(JSON.stringify({ user }), { status: 200 });
}

async function renderApp(): Promise<SessionModule> {
    vi.resetModules();
    const session = await import("../../../word-addin/src/taskpane/auth/session");
    // `as string`: Vite still sees the literal, but tsc does not follow it, so
    // App's UI graph (svg assets, dropdown primitives) stays out of the
    // frontend type-check.
    const { default: App } = (await import(
        "../../../word-addin/src/taskpane/App" as string
    )) as { default: () => React.ReactElement };
    render(<App />);
    return session;
}

function retryScreen() {
    return screen.queryByText("Couldn't reach Pandian");
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
    headerProps.length = 0;
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", onUnhandled);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    expect(unhandled).toEqual([]);
});

describe("App session gate", () => {
    it("shows only a loading indicator while the session check is pending, never the retry screen", async () => {
        vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
        await renderApp();
        expect(screen.getByRole("progressbar")).toBeInTheDocument();
        expect(retryScreen()).toBeNull();
        expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        expect(screen.queryByTestId("task-pane-header")).toBeNull();
    });

    it("AC1: boots straight into the task pane with the local user, with no sign-in or sign-out anywhere", async () => {
        const fetchMock = vi.fn(async () => userResponse());
        vi.stubGlobal("fetch", fetchMock);
        await renderApp();
        expect(await screen.findByTestId("task-pane-header")).toBeInTheDocument();
        expect(screen.getByTestId("chat-panel")).toBeInTheDocument();
        expect(retryScreen()).toBeNull();
        expect(document.body.textContent ?? "").not.toMatch(SIGN_IN);
        // No sign-out control is wired into the header.
        const propNames = Object.keys(headerProps.at(-1) ?? {});
        expect(propNames.filter((name) => SIGN_IN.test(name) || /logout|signout/i.test(name))).toEqual([]);
        // No OAuth dialog: the pane only asked for the session.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/\/auth\/session$/);
        const office = (globalThis as { Office?: unknown }).Office;
        expect(office).toBeUndefined();
    });

    it.each([
        ["a 401", () => new Response(null, { status: 401 })],
        ["a null user", () => userResponse(null)],
        ["a 500", () => new Response("boom", { status: 500 })],
        ["malformed JSON", () => new Response("not json", { status: 200 })],
    ])("AC2: %s at boot shows the retry screen and no sign-in", async (_name, respond) => {
        vi.stubGlobal("fetch", vi.fn(async () => respond()));
        await renderApp();
        expect(await screen.findByText("Couldn't reach Pandian")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
        expect(screen.queryByTestId("task-pane-header")).toBeNull();
        expect(document.body.textContent ?? "").not.toMatch(SIGN_IN);
    });

    it("AC2: a network failure shows the retry screen; Retry re-checks and recovers", async () => {
        const fetchMock = vi.fn(async (): Promise<Response> => {
            throw new TypeError("Failed to fetch");
        });
        vi.stubGlobal("fetch", fetchMock);
        await renderApp();
        expect(await screen.findByText("Couldn't reach Pandian")).toBeInTheDocument();
        expect(screen.getByRole("alert").textContent).not.toMatch(/Failed to fetch/);

        fetchMock.mockImplementation(async () => userResponse());
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByTestId("task-pane-header")).toBeInTheDocument();
        expect(retryScreen()).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("AC2: a failed Retry stays on the retry screen with an error message and no unhandled rejection", async () => {
        const fetchMock = vi.fn(async (): Promise<Response> => {
            throw new TypeError("Failed to fetch");
        });
        vi.stubGlobal("fetch", fetchMock);
        await renderApp();
        await screen.findByText("Couldn't reach Pandian");

        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        expect(await screen.findByText("Couldn't reach Pandian")).toBeInTheDocument();
        const alert = screen.getByRole("alert");
        // An error sentence beyond the heading, not the generic fallback.
        expect(alert.textContent).not.toContain("Check that Pandian is running, then retry.");
        expect(alert.textContent?.replace("Couldn't reach Pandian", "").replace("Retry", "").trim()).not.toBe("");
    });

    it("Retry clicked twice quickly sends one re-check", async () => {
        let answer: ((response: Response) => void) | null = null;
        const fetchMock = vi.fn(async (): Promise<Response> => {
            throw new TypeError("Failed to fetch");
        });
        vi.stubGlobal("fetch", fetchMock);
        await renderApp();
        const button = await screen.findByRole("button", { name: "Retry" });
        fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
            answer = resolve;
        }));
        // The second click lands on the same (detached) button before the
        // loading render could remove it.
        fireEvent.click(button);
        fireEvent.click(button);
        await waitFor(() => expect(answer).not.toBeNull());
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await act(async () => answer?.(userResponse()));
        expect(await screen.findByTestId("task-pane-header")).toBeInTheDocument();
    });

    it("a session that ends mid-use (markSessionEnded) drops to the retry screen; Retry recovers", async () => {
        const fetchMock = vi.fn(async () => userResponse());
        vi.stubGlobal("fetch", fetchMock);
        const session = await renderApp();
        await screen.findByTestId("task-pane-header");

        act(() => session.markSessionEnded());
        expect(await screen.findByText("Couldn't reach Pandian")).toBeInTheDocument();
        expect(screen.queryByTestId("task-pane-header")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByTestId("task-pane-header")).toBeInTheDocument();
    });
});

describe("SessionUnavailable", () => {
    it("shows the error message when there is one, else the running-check hint", () => {
        const { rerender } = render(<SessionUnavailable message={"Can't reach the server."} onRetry={() => {}} />);
        expect(screen.getByRole("alert")).toHaveTextContent("Can't reach the server.");
        rerender(<SessionUnavailable message={null} onRetry={() => {}} />);
        expect(screen.getByRole("alert")).toHaveTextContent("Check that Pandian is running, then retry.");
    });

    it("shows the hint when the message is empty", () => {
        render(<SessionUnavailable message="" onRetry={() => {}} />);
        // `||` falls back to the hint for "" as well as for null.
        expect(screen.getByRole("alert")).toHaveTextContent("Check that Pandian is running");
    });

    it("a11y: Retry is a non-submit button with an accessible name, focusable, with a visible focus ring", () => {
        const onRetry = vi.fn();
        render(<SessionUnavailable message={null} onRetry={onRetry} />);
        const button = screen.getByRole("button", { name: "Retry" });
        expect(button).toHaveAttribute("type", "button");
        button.focus();
        expect(document.activeElement).toBe(button);
        expect(button.className).toMatch(/focus-visible:ring/);
        fireEvent.keyDown(button, { key: "Enter" });
        fireEvent.click(button);
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("announces itself as an alert and offers no sign-in action", () => {
        render(<SessionUnavailable message={null} onRetry={() => {}} />);
        expect(screen.getByRole("alert")).toBeInTheDocument();
        expect(screen.getAllByRole("button")).toHaveLength(1);
        expect(document.body.textContent ?? "").not.toMatch(SIGN_IN);
    });

    it("lets a long unbroken error (an origin URL) wrap instead of overflowing the narrow pane", () => {
        const long = `Can't reach https://${"a".repeat(180)}.example.internal:3001. Check your connection.`;
        render(<SessionUnavailable message={long} onRetry={() => {}} />);
        const line = screen.getByText(long);
        expect(line.className).toMatch(/break-words|\[overflow-wrap:anywhere\]|break-all|wrap-anywhere/);
    });
});
