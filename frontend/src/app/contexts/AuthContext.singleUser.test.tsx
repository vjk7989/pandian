import { useEffect } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewportUI, clearToasts } from "@pandian/ui";
import { AuthProvider, useAuth } from "./AuthContext";
import { AUTH_SESSION_INVALIDATED_EVENT } from "@/app/lib/authEvents";

// Single-user local mode: there is no sign-in page and no sign-out. When the
// API reports the session gone, the only honest advice is to reload Pandian;
// the provider must not point at a login route or offer a sign-out.

const { clearLegacyBrowserAuthStorage, getAuthSession } = vi.hoisted(() => ({
    clearLegacyBrowserAuthStorage: vi.fn(),
    getAuthSession: vi.fn(),
}));

vi.mock("@/app/lib/authApi", () => ({ clearLegacyBrowserAuthStorage, getAuthSession }));

const localUser = { id: "local", email: "local@pandian.local", pendingEmail: null, createdWithGoogle: false };

// A holder object, filled from an effect, so the render stays pure.
const holder: { current: ReturnType<typeof useAuth> | null } = { current: null };
function Consumer() {
    const auth = useAuth();
    useEffect(() => {
        holder.current = auth;
    });
    return (
        <>
            <span data-testid="user">{auth.user?.email ?? "none"}</span>
            <span data-testid="loading">{String(auth.authLoading)}</span>
            <span data-testid="error">{auth.authError ?? ""}</span>
        </>
    );
}

const renderProvider = () =>
    render(
        <AuthProvider>
            <Consumer />
            <ToastViewportUI />
        </AuthProvider>,
    );

const REMOVED_ROUTE = /\/(login|signup|setup|forgot-password|reset-password|verify-mfa|auth\/callback|settings\/security)(?=$|[/?#])/;

describe("AuthProvider (single-user)", () => {
    beforeEach(() => {
        holder.current = null;
        clearToasts();
        getAuthSession.mockReset();
        clearLegacyBrowserAuthStorage.mockReset();
        window.localStorage.clear();
        window.history.pushState({}, "", "/assistant");
    });
    afterEach(() => {
        clearToasts();
        window.history.pushState({}, "", "/");
    });

    it("says to reload when the session expires, never to log or sign in", async () => {
        getAuthSession.mockResolvedValue(localUser);
        renderProvider();
        await screen.findByText(localUser.email);

        fireEvent(window, new Event(AUTH_SESSION_INVALIDATED_EVENT));

        const error = screen.getByTestId("error").textContent ?? "";
        expect(error).toMatch(/reload/i);
        expect(error).not.toMatch(/log ?in|sign ?in|password/i);
        expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    it("offers no navigation to a removed route and stays on the current page", async () => {
        getAuthSession.mockResolvedValue(localUser);
        renderProvider();
        await screen.findByText(localUser.email);

        fireEvent(window, new Event(AUTH_SESSION_INVALIDATED_EVENT));

        await waitFor(() => expect(screen.getByTestId("error")).not.toBeEmptyDOMElement());
        expect(window.location.pathname).toBe("/assistant");
        for (const link of document.querySelectorAll("a[href]")) {
            expect(link.getAttribute("href")).not.toMatch(REMOVED_ROUTE);
        }
        expect(screen.queryByRole("button", { name: /log ?in|sign ?in|sign ?out|log ?out/i })).toBeNull();
        expect(document.body.textContent ?? "").not.toMatch(/log ?in again|sign ?in again/i);
    });

    it("keeps the same message when the session is invalidated twice", async () => {
        getAuthSession.mockResolvedValue(localUser);
        renderProvider();
        await screen.findByText(localUser.email);

        fireEvent(window, new Event(AUTH_SESSION_INVALIDATED_EVENT));
        const first = screen.getByTestId("error").textContent;
        fireEvent(window, new Event(AUTH_SESSION_INVALIDATED_EVENT));
        expect(screen.getByTestId("error").textContent).toBe(first);
        expect(screen.getByTestId("user")).toHaveTextContent("none");
    });

    it("handles an invalidation that arrives before the first session check answers", async () => {
        let resolve!: (u: typeof localUser) => void;
        getAuthSession.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderProvider();

        fireEvent(window, new Event(AUTH_SESSION_INVALIDATED_EVENT));
        expect(screen.getByTestId("loading")).toHaveTextContent("false");
        expect(screen.getByTestId("error").textContent ?? "").toMatch(/reload/i);

        resolve(localUser);
        await waitFor(() => expect(getAuthSession).toHaveBeenCalled());
        expect(window.location.pathname).toBe("/assistant");
    });

    it("exposes no sign-out, email-change or password member", async () => {
        getAuthSession.mockResolvedValue(localUser);
        renderProvider();
        await screen.findByText(localUser.email);

        expect(holder.current).not.toBeNull();
        for (const name of ["signOut", "signIn", "logout", "updateEmail", "setPassword", "deleteAccount"]) {
            expect(holder.current, name).not.toHaveProperty(name);
        }
        expect(typeof holder.current!.refreshSession).toBe("function");
        expect(typeof holder.current!.retrySession).toBe("function");
    });
});
