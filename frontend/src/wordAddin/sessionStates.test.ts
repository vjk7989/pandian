/**
 * Single-user local mode (A5): the Word add-in's session store has no
 * sign-in. Every state the session check can end in is either the local
 * user, or "no user" with a retry. These cases pin each backend answer, the
 * retry path, concurrent retries and a session that ends mid-use.
 *
 * The store is module state, so every test imports a fresh copy.
 */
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

import * as Sentry from "@sentry/react";

type SessionModule = typeof import("../../../word-addin/src/taskpane/auth/session");

const LOCAL_USER = {
    id: "local",
    email: "local@pandian.local",
    pendingEmail: null,
    createdWithGoogle: false,
};

const SIGN_IN = /\b(sign|log)(g?ed|g?ing)?[\s-]*(back[\s-]*)?(in|out)\b|password/i;

function userResponse(user: unknown = LOCAL_USER): Response {
    return new Response(JSON.stringify({ user }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });
}

async function freshSession(): Promise<SessionModule> {
    vi.resetModules();
    return import("../../../word-addin/src/taskpane/auth/session");
}

function settledAfterInitialize(session: SessionModule): Promise<void> {
    return new Promise<void>((resolve) => {
        const unsubscribe = session.subscribe(() => {
            if (!session.getSessionState().loading) {
                unsubscribe();
                resolve();
            }
        });
    });
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    vi.mocked(Sentry.captureException).mockClear();
    vi.mocked(Sentry.captureMessage).mockClear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    // Let any stray rejection surface before asserting there was none.
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", onUnhandled);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    expect(unhandled).toEqual([]);
});

describe("session states at boot", () => {
    it("starts in the loading state with no user and no error, so no retry screen can flash", async () => {
        const session = await freshSession();
        expect(session.getSessionState()).toEqual({ user: null, loading: true, error: null });
    });

    it("the local user: loads straight into a signed-in-free session with no error", async () => {
        const session = await freshSession();
        const fetchMock = vi.fn(async () => userResponse());
        vi.stubGlobal("fetch", fetchMock);
        const settled = settledAfterInitialize(session);
        session.initialize();
        await settled;

        expect(session.getSessionState()).toEqual({ user: LOCAL_USER, loading: false, error: null });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toMatch(/\/auth\/session$/);
        expect(init).toMatchObject({ credentials: "include", cache: "no-store" });
    });

    it("a 200 whose user is null ends with no user and no error", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => userResponse(null)));
        await session.retrySession();
        expect(session.getSessionState()).toEqual({ user: null, loading: false, error: null });
    });

    it("a 200 with no user field ends with no usable user (the pane shows the retry state)", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
        await session.retrySession();
        const state = session.getSessionState();
        // Documented: the store passes `undefined` through rather than null;
        // App treats any falsy user as "no session".
        expect(state.user).toBeFalsy();
        expect(state.loading).toBe(false);
    });

    it("a 401 at boot ends with no user, no error and nothing reported", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Missing auth session" }), { status: 401 })));
        await session.retrySession();
        expect(session.getSessionState()).toEqual({ user: null, loading: false, error: null });
        expect(Sentry.captureException).not.toHaveBeenCalled();
        expect(Sentry.captureMessage).not.toHaveBeenCalled();
    });

    it("a network failure ends with no user and an error naming no sign-in", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }));
        await session.retrySession();
        const state = session.getSessionState();
        expect(state.user).toBeNull();
        expect(state.loading).toBe(false);
        expect(state.error).toMatch(/\S/);
        expect(state.error).not.toMatch(SIGN_IN);
        expect(state.error).not.toMatch(/Failed to fetch/);
    });

    it("a 500 ends with no user and an error that never echoes the server body", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () =>
            new Response(JSON.stringify({ detail: "relation user_profiles does not exist" }), { status: 500 }),
        ));
        await session.retrySession();
        const state = session.getSessionState();
        expect(state.user).toBeNull();
        expect(state.loading).toBe(false);
        expect(state.error).toMatch(/\S/);
        expect(state.error).not.toMatch(/user_profiles/);
        expect(state.error).not.toMatch(SIGN_IN);
    });

    it("a 200 with a body that is not JSON ends on the retry copy and is reported once", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>proxy</html>", { status: 200 })));
        await session.retrySession();
        const state = session.getSessionState();
        expect(state.user).toBeNull();
        expect(state.loading).toBe(false);
        expect(state.error).toBe("Couldn't reach Pandian. Try again.");
        expect(state.error).not.toMatch(/proxy|JSON|Unexpected token/i);
        // refreshSession files it; retrySession sees it is already reported.
        expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it("initialize twice asks the backend once", async () => {
        const session = await freshSession();
        const fetchMock = vi.fn(async () => userResponse());
        vi.stubGlobal("fetch", fetchMock);
        const settled = settledAfterInitialize(session);
        session.initialize();
        session.initialize();
        await settled;
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("retrySession", () => {
    it("never rejects, even when the check fails, so a Retry click cannot leave an unhandled rejection", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }));
        await expect(session.retrySession()).resolves.toBeUndefined();
        await expect(session.retrySession()).resolves.toBeUndefined();
        expect(session.getSessionState().user).toBeNull();
        expect(session.getSessionState().error).toMatch(/\S/);
    });

    it("shows loading and clears the old error while the re-check is in flight", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }));
        await session.retrySession();
        expect(session.getSessionState().error).toMatch(/\S/);

        let answer!: (response: Response) => void;
        vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
            answer = resolve;
        })));
        const pending = session.retrySession();
        expect(session.getSessionState()).toEqual({ user: null, loading: true, error: null });
        answer(userResponse());
        await pending;
        expect(session.getSessionState()).toEqual({ user: LOCAL_USER, loading: false, error: null });
    });

    it("a failed retry after a failed check stays on the retry state with an error", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
        await session.retrySession();
        await session.retrySession();
        const state = session.getSessionState();
        expect(state).toMatchObject({ user: null, loading: false });
        expect(state.error).toMatch(/\S/);
    });

    it("two concurrent retries send one request and end in one consistent state", async () => {
        const session = await freshSession();
        let answer!: (response: Response) => void;
        const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
            answer = resolve;
        }));
        vi.stubGlobal("fetch", fetchMock);
        const states: Array<ReturnType<SessionModule["getSessionState"]>> = [];
        session.subscribe(() => states.push(session.getSessionState()));

        const first = session.retrySession();
        const second = session.retrySession();
        expect(session.getSessionState().loading).toBe(true);
        answer(userResponse());
        await Promise.all([first, second]);

        // Documented behaviour: the in-flight check is shared.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(session.getSessionState()).toEqual({ user: LOCAL_USER, loading: false, error: null });
        // Every broadcast after the answer carries the user: no state in
        // which the retry screen could reappear once the user arrived.
        const firstWithUser = states.findIndex((s) => s.user !== null);
        expect(firstWithUser).toBeGreaterThanOrEqual(0);
        expect(states.slice(firstWithUser).every((s) => s.user?.id === "local" && s.error === null)).toBe(true);
    });

    it("two concurrent retries that both fail end with no user, an error and loading off", async () => {
        const session = await freshSession();
        let fail!: (error: unknown) => void;
        const fetchMock = vi.fn(() => new Promise<Response>((_resolve, reject) => {
            fail = reject;
        }));
        vi.stubGlobal("fetch", fetchMock);
        const first = session.retrySession();
        const second = session.retrySession();
        fail(new TypeError("Failed to fetch"));
        await expect(Promise.all([first, second])).resolves.toBeDefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const state = session.getSessionState();
        expect(state).toMatchObject({ user: null, loading: false });
        expect(state.error).toMatch(/\S/);
    });

    it("a retry while the boot check is still loading shares that check", async () => {
        const session = await freshSession();
        let answer!: (response: Response) => void;
        const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
            answer = resolve;
        }));
        vi.stubGlobal("fetch", fetchMock);
        session.initialize();
        // initialize clears legacy storage before it asks; wait for the ask.
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const retried = session.retrySession();
        expect(session.getSessionState().loading).toBe(true);
        answer(userResponse());
        await retried;
        await vi.waitFor(() => expect(session.getSessionState().loading).toBe(false));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(session.getSessionState()).toEqual({ user: LOCAL_USER, loading: false, error: null });
    });
});

describe("markSessionEnded", () => {
    it("after a 401 mid-use drops to the retry state, and a retry recovers", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => userResponse()));
        await session.retrySession();
        expect(session.getSessionState().user).toEqual(LOCAL_USER);

        const listener = vi.fn();
        session.subscribe(listener);
        session.markSessionEnded();
        expect(session.getSessionState()).toEqual({ user: null, loading: false, error: null });
        expect(listener).toHaveBeenCalledTimes(1);

        await session.retrySession();
        expect(session.getSessionState()).toEqual({ user: LOCAL_USER, loading: false, error: null });
    });

    it("is a no-op with no user, so it cannot clear a retry error or broadcast", async () => {
        const session = await freshSession();
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }));
        await session.retrySession();
        const before = session.getSessionState();
        const listener = vi.fn();
        session.subscribe(listener);
        session.markSessionEnded();
        expect(session.getSessionState()).toEqual(before);
        expect(listener).not.toHaveBeenCalled();
    });

    it("unsubscribe stops further broadcasts", async () => {
        const session = await freshSession();
        const listener = vi.fn();
        const unsubscribe = session.subscribe(listener);
        unsubscribe();
        vi.stubGlobal("fetch", vi.fn(async () => userResponse()));
        await session.retrySession();
        expect(listener).not.toHaveBeenCalled();
    });
});
