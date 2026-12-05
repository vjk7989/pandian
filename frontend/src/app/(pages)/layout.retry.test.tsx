import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PandianLayout from "./layout";

// Single-user local mode: the (pages) layout must never send anyone to a
// sign-in page. These cases pin each session state and the retry round trip.

const REMOVED_AUTH = /^\/(login|signup|setup|forgot-password|reset-password|verify-mfa|auth\/callback)(?=$|[/?#])/;

type AuthState = {
    authLoading: boolean;
    isAuthenticated: boolean;
    retrySession: () => Promise<unknown>;
};

const state = vi.hoisted(() => ({
    auth: {} as AuthState,
    pathname: "/projects",
    push: vi.fn(),
    replace: vi.fn(),
    redirect: vi.fn(),
}));
vi.mock("next/navigation", () => ({
    usePathname: () => state.pathname,
    useRouter: () => ({ push: state.push, replace: state.replace, prefetch: vi.fn() }),
    redirect: state.redirect,
}));
vi.mock("@/app/contexts/AuthContext", () => ({ useAuth: () => state.auth }));
vi.mock("@/app/contexts/ChatHistoryContext", () => ({
    ChatHistoryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/app/contexts/WorkspaceContext", () => ({
    WorkspaceProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/app/components/shared/AppSidebar", () => ({ AppSidebar: () => <aside>Sidebar</aside> }));
vi.mock("@/app/components/shared/FullScreenLoader", () => ({
    FullScreenLoader: () => <div data-testid="loader">Loading</div>,
}));

function navigatedToAuth(): string[] {
    return [...state.push.mock.calls, ...state.replace.mock.calls, ...state.redirect.mock.calls]
        .map((call) => String(call[0]))
        .filter((target) => REMOVED_AUTH.test(target));
}

function renderLayout() {
    return render(
        <PandianLayout>
            <p>Workspace</p>
        </PandianLayout>,
    );
}

describe("(pages) layout in single-user mode", () => {
    let locationAssign: ReturnType<typeof vi.fn>;
    const originalLocation = window.location;

    beforeEach(() => {
        vi.clearAllMocks();
        state.pathname = "/projects";
        locationAssign = vi.fn();
        Object.defineProperty(window, "location", {
            configurable: true,
            writable: true,
            value: { ...originalLocation, assign: locationAssign, replace: locationAssign },
        });
    });
    afterEach(() => {
        Object.defineProperty(window, "location", {
            configurable: true,
            writable: true,
            value: originalLocation,
        });
        // Nothing in any case may have tried to reach a sign-in page.
        expect(navigatedToAuth()).toEqual([]);
        expect(locationAssign).not.toHaveBeenCalled();
    });

    it("shows the loader while the session loads, with no flash of the error state", () => {
        state.auth = { authLoading: true, isAuthenticated: false, retrySession: vi.fn() };
        renderLayout();
        expect(screen.getByTestId("loader")).toBeInTheDocument();
        expect(screen.queryByText("Couldn't reach Pandian")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });

    it("keeps the loader while loading even if a stale user is still present", () => {
        state.auth = { authLoading: true, isAuthenticated: true, retrySession: vi.fn() };
        renderLayout();
        expect(screen.getByTestId("loader")).toBeInTheDocument();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });

    it("renders children for the local user", () => {
        state.auth = { authLoading: false, isAuthenticated: true, retrySession: vi.fn() };
        renderLayout();
        expect(screen.getByText("Workspace")).toBeInTheDocument();
        expect(screen.queryByText("Couldn't reach Pandian")).not.toBeInTheDocument();
    });

    it("shows a retry state, not a blank page, when the session can't be loaded", () => {
        const retrySession = vi.fn(async () => null);
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        renderLayout();
        expect(screen.getByText("Couldn't reach Pandian")).toBeVisible();
        expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
        expect(screen.queryByTestId("loader")).not.toBeInTheDocument();
        // Retry is an action, never a link out to a sign-in page.
        expect(screen.queryByRole("link")).toBeNull();
        expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
        expect(retrySession).not.toHaveBeenCalled();
    });

    it.each(["/assistant", "/settings/account", "/projects/p1/assistant/chat/c1"])(
        "shows the retry state on %s too",
        (pathname) => {
            state.pathname = pathname;
            state.auth = { authLoading: false, isAuthenticated: false, retrySession: vi.fn(async () => null) };
            renderLayout();
            expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
        },
    );

    it("Retry calls retrySession and recovers to children once the session loads", async () => {
        const retrySession = vi.fn(async () => {
            // The provider settles: the local user is back.
            state.auth = { ...state.auth, isAuthenticated: true };
            return { id: "local" };
        });
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        const { rerender } = renderLayout();

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        expect(retrySession).toHaveBeenCalledOnce();
        rerender(
            <PandianLayout>
                <p>Workspace</p>
            </PandianLayout>,
        );
        expect(screen.getByText("Workspace")).toBeInTheDocument();
        expect(screen.queryByText("Couldn't reach Pandian")).not.toBeInTheDocument();
    });

    it("a retry that still finds no session stays on the retry state", async () => {
        const retrySession = vi.fn(async () => null);
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        renderLayout();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        expect(retrySession).toHaveBeenCalledOnce();
        expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });

    it("a retry that fails (retrySession rejects) stays on the retry state", async () => {
        // AuthContext.refreshSession rethrows after recording the error.
        const retrySession = vi.fn(() => {
            const p = Promise.reject(new TypeError("Failed to fetch"));
            p.catch(() => {}); // this case is about the UI state only
            return p;
        });
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        renderLayout();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        expect(retrySession).toHaveBeenCalledOnce();
        expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });

    it("handles the rejection of a failed retry instead of leaving it unhandled", async () => {
        // AuthContext.refreshSession rethrows; `void retrySession()` would
        // leave that rejection unhandled (a console/Sentry unhandledrejection
        // on every failed Retry). Observe whether the layout attaches a
        // rejection handler: a Promise subclass makes both `.catch` and
        // `await` go through its observable `then`.
        let handled = false;
        class TrackedPromise<T> extends Promise<T> {
            override then<A = T, B = never>(
                onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
                onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
            ): Promise<A | B> {
                if (typeof onRejected === "function") handled = true;
                return super.then(onFulfilled, onRejected);
            }
        }
        // Not vi.fn: Vitest's mock attaches its own `then` to a returned
        // promise to record settledResults, which would mask the layout.
        let calls = 0;
        const retrySession = () => {
            calls += 1;
            const p = new TrackedPromise<never>((_, reject) => reject(new TypeError("Failed to fetch")));
            // Keep the test run itself free of an unhandled rejection without
            // marking `handled` (this goes straight to the native method).
            Promise.prototype.then.call(p, undefined, () => {});
            return p;
        };
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        renderLayout();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        expect(calls).toBe(1);
        expect(handled).toBe(true);
    });

    it("can be retried more than once", async () => {
        const retrySession = vi.fn(async () => null);
        state.auth = { authLoading: false, isAuthenticated: false, retrySession };
        renderLayout();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        });
        await waitFor(() => expect(retrySession).toHaveBeenCalledTimes(2));
    });

    it("goes back to the loader while a retry is loading, then to children", () => {
        state.auth = { authLoading: false, isAuthenticated: false, retrySession: vi.fn(async () => null) };
        const { rerender } = renderLayout();
        state.auth = { ...state.auth, authLoading: true };
        rerender(<PandianLayout><p>Workspace</p></PandianLayout>);
        expect(screen.getByTestId("loader")).toBeInTheDocument();
        state.auth = { ...state.auth, authLoading: false, isAuthenticated: true };
        rerender(<PandianLayout><p>Workspace</p></PandianLayout>);
        expect(screen.getByText("Workspace")).toBeInTheDocument();
    });

    it("drops to the retry state, not a redirect, when the session is lost mid-use", () => {
        state.auth = { authLoading: false, isAuthenticated: true, retrySession: vi.fn(async () => null) };
        const { rerender } = renderLayout();
        expect(screen.getByText("Workspace")).toBeInTheDocument();
        state.auth = { ...state.auth, isAuthenticated: false };
        rerender(<PandianLayout><p>Workspace</p></PandianLayout>);
        expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
        expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });
});
