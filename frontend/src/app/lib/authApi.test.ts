import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeError } from "@pandian/client";
import { isReported } from "@/app/lib/errorReporting";
import {
    AuthApiError,
    challengeAndVerifyMfa,
    clearLegacyBrowserAuthStorage,
    getAuthSession,
    getMfaAssurance,
    listMfaFactors,
} from "./authApi";

const reporting = vi.hoisted(() => ({
    reportApiFailure: vi.fn(),
    reportNetworkFailure: vi.fn(),
}));
vi.mock("@/app/lib/errorReporting", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/errorReporting")>()),
    ...reporting,
}));

const fetchMock = vi.fn();
const user = {
    id: "user-1",
    email: "lawyer@example.test",
    pendingEmail: null,
    createdWithGoogle: false,
};

describe("cookie auth client", () => {
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
        window.localStorage.clear();
        window.sessionStorage.clear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    describe("reporting", () => {
        it("reports a 5xx like the API client, with the route, code and request id", async () => {
            fetchMock.mockResolvedValue(
                new Response(
                    JSON.stringify({ code: "internal_error", request_id: "req-1" }),
                    { status: 500, headers: { "Content-Type": "application/json" } },
                ),
            );

            const error = await getAuthSession().catch((e) => e);

            expect(reporting.reportApiFailure).toHaveBeenCalledWith({
                operation: "auth.session",
                path: "/api/auth/session",
                method: "GET",
                status: 500,
                code: "internal_error",
                requestId: "req-1",
                error,
                reportingOwner: undefined,
            });
        });

        // MIK-125: the backend answers an unreachable GoTrue with 503
        // upstream_unavailable and has already filed the one event for it.
        it("does not report a 503 the backend already reported, and shows its fixed sentence", async () => {
            fetchMock.mockResolvedValue(
                new Response(
                    JSON.stringify({
                        code: "upstream_unavailable",
                        reporting_owner: "backend",
                        detail: "server text",
                        request_id: "req-2",
                    }),
                    { status: 503, headers: { "Content-Type": "application/json" } },
                ),
            );

            const error = await getAuthSession().catch((e) => e);

            expect(error).toMatchObject({
                status: 503,
                code: "upstream_unavailable",
                requestId: "req-2",
                message: "The server is temporarily unreachable. Please try again shortly.",
            });
            // reportApiFailure deduplicates only the explicit protocol owner.
            expect(reporting.reportApiFailure).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ status: 503, code: "upstream_unavailable", reportingOwner: "backend", error }),
            );
        });

        it("does not report a 4xx: it is the auth server's answer", async () => {
            fetchMock.mockResolvedValue(
                new Response(JSON.stringify({ code: "invalid_credentials" }), {
                    status: 400,
                    headers: { "Content-Type": "application/json" },
                }),
            );

            await getAuthSession().catch(() => undefined);

            expect(reporting.reportApiFailure).not.toHaveBeenCalled();
            expect(reporting.reportNetworkFailure).not.toHaveBeenCalled();
        });

        it("reports a request that never got a response as a network failure", async () => {
            const failure = new TypeError("Failed to fetch");
            fetchMock.mockRejectedValue(failure);

            await expect(getMfaAssurance()).rejects.toBe(failure);

            expect(reporting.reportNetworkFailure).toHaveBeenCalledWith(failure, {
                method: "GET",
                url: "/api/auth/mfa/assurance",
            });
        });

        it("only marks a retry that never got a response, so the retry loop files nothing", async () => {
            // AuthContext retries a session check with `report: false`: the
            // first failure of the streak was already reported, and each
            // retry must neither file a new event nor leave the error
            // unmarked for a later notifyError to pick up.
            const failure = new TypeError("Failed to fetch");
            fetchMock.mockRejectedValue(failure);

            await expect(getAuthSession({ report: false })).rejects.toBe(failure);

            expect(reporting.reportNetworkFailure).not.toHaveBeenCalled();
            expect(isReported(failure)).toBe(true);
        });

        it("reports an AbortError without an aborted caller signal", async () => {
            const abort = new DOMException("The operation was aborted.", "AbortError");
            fetchMock.mockRejectedValue(abort);

            await expect(getMfaAssurance()).rejects.toBe(abort);

            expect(reporting.reportNetworkFailure).toHaveBeenCalledWith(abort, { method: "GET", url: "/api/auth/mfa/assurance" });
        });
    });

    it("carries the request id off an auth failure, body first", async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    code: "invalid_credentials",
                    detail: "The email or password is incorrect.",
                    request_id: "req-body",
                }),
                {
                    status: 400,
                    headers: {
                        "Content-Type": "application/json",
                        "x-request-id": "req-header",
                    },
                },
            ),
        );

        const error = await getAuthSession().catch((e) => e);
        expect(error).toBeInstanceOf(AuthApiError);
        expect((error as AuthApiError).requestId).toBe("req-body");
        // Without this, support has nothing to search the logs for: the
        // auth screens are the one place the API client is not used.
        expect(describeError(error).requestId).toBe("req-body");
    });

    it("falls back to the x-request-id header", async () => {
        fetchMock.mockResolvedValue(
            new Response("gateway exploded", {
                status: 500,
                headers: { "x-request-id": "req-header" },
            }),
        );

        const error = await getAuthSession().catch((e) => e);
        expect((error as AuthApiError).requestId).toBe("req-header");
        expect(describeError(error).requestId).toBe("req-header");
    });

    it("reads the session through the same-origin gateway without an Authorization header", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ user }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            }),
        );

        await expect(getAuthSession()).resolves.toEqual(user);
        expect(fetchMock).toHaveBeenCalledWith(
            "/api/auth/session",
            expect.objectContaining({
                credentials: "include",
                cache: "no-store",
            }),
        );
        expect((fetchMock.mock.calls[0][1] as RequestInit).headers).not.toHaveProperty("Authorization");
    });

    it("maps an expired cookie session to a signed-out state", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ detail: "expired" }), {
                status: 401,
                headers: { "Content-Type": "application/json" },
            }),
        );

        await expect(getAuthSession()).resolves.toBeNull();
    });

    it("returns the current cookie-authenticated user", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ user }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            }),
        );

        await expect(getAuthSession()).resolves.toEqual(user);
    });

    it("does not hide non-401 session errors", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ detail: "Unavailable" }), {
                status: 503,
                headers: { "Content-Type": "application/json" },
            }),
        );

        await expect(getAuthSession()).rejects.toMatchObject({
            status: 503,
            message: "Authentication could not be completed.",
        });
    });

    it("preserves structured server auth failures", async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    code: "invalid_credentials",
                    detail: "Invalid login credentials",
                }),
                {
                    status: 400,
                    headers: { "Content-Type": "application/json" },
                },
            ),
        );

        const error = await getAuthSession().catch(
            (caught) => caught,
        );
        expect(error).toBeInstanceOf(AuthApiError);
        expect(error).toMatchObject({
            status: 400,
            code: "invalid_credentials",
            message: "Invalid login credentials",
        });
    });

    it.each([
        [
            "combined factor verification",
            () => challengeAndVerifyMfa("factor-1", "123456"),
            "/api/auth/mfa/challenge-and-verify",
            "POST",
            { factorId: "factor-1", code: "123456" },
        ],
        [
            "factor listing",
            () => listMfaFactors(),
            "/api/auth/mfa/factors",
            undefined,
            undefined,
        ],
        [
            "assurance lookup",
            () => getMfaAssurance(),
            "/api/auth/mfa/assurance",
            undefined,
            undefined,
        ],
    ] as const)(
        "sends the %s request through the auth gateway",
        async (_name, invoke, path, method, body) => {
            fetchMock.mockResolvedValue(
                new Response(JSON.stringify({ user }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                }),
            );

            await invoke();

            expect(fetchMock).toHaveBeenCalledWith(
                path,
                expect.objectContaining({
                    ...(method ? { method } : {}),
                    ...(body ? { body: JSON.stringify(body) } : {}),
                    credentials: "include",
                    cache: "no-store",
                }),
            );
        },
    );

    it("uses a safe fallback for malformed auth error responses", async () => {
        fetchMock.mockResolvedValue(new Response("not-json", { status: 500 }));

        await expect(getAuthSession()).rejects.toMatchObject({
            status: 500,
            code: null,
            message: "Authentication could not be completed.",
        });
    });

    it("removes legacy Supabase sessions without touching unrelated settings", () => {
        window.localStorage.setItem("sb-project-auth-token", "access-token");
        window.sessionStorage.setItem("supabase.auth.session", "refresh-token");
        window.localStorage.setItem("sidebarOpen", "true");

        clearLegacyBrowserAuthStorage();

        expect(window.localStorage.getItem("sb-project-auth-token")).toBeNull();
        expect(
            window.sessionStorage.getItem("supabase.auth.session"),
        ).toBeNull();
        expect(window.localStorage.getItem("sidebarOpen")).toBe("true");
    });

    it("is a no-op during server rendering", () => {
        vi.stubGlobal("window", undefined);
        expect(() => clearLegacyBrowserAuthStorage()).not.toThrow();
    });
});

it("does not expose an unowned auth server's internal 5xx detail", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "PRIVATE_DATABASE_FAILURE" }), { status: 500 })));
    try {
        await expect(getAuthSession()).rejects.toMatchObject({ message: "Authentication could not be completed.", reportingOwner: undefined });
    } finally { vi.unstubAllGlobals(); }
});

describe("cookie auth client edge responses", () => {
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it("resolves a 204 without reading a body", async () => {
        const response = new Response(null, { status: 204 });
        const json = vi.spyOn(response, "json");
        fetchMock.mockResolvedValue(response);

        await expect(challengeAndVerifyMfa("factor-1", "123456")).resolves.toBeUndefined();
        expect(json).not.toHaveBeenCalled();
    });

    it("reports a POST that never got a response with its method", async () => {
        const failure = new TypeError("Failed to fetch");
        fetchMock.mockRejectedValue(failure);

        await expect(challengeAndVerifyMfa("factor-1", "123456")).rejects.toBe(failure);

        expect(reporting.reportNetworkFailure).toHaveBeenCalledExactlyOnceWith(failure, {
            method: "POST",
            url: "/api/auth/mfa/challenge-and-verify",
        });
    });

    it("only marks a 5xx on an unreported retry", async () => {
        fetchMock.mockResolvedValue(new Response("{}", { status: 502 }));

        const error = await getAuthSession({ report: false }).catch((caught) => caught);

        expect(error).toBeInstanceOf(AuthApiError);
        expect(reporting.reportApiFailure).not.toHaveBeenCalled();
        expect(isReported(error)).toBe(true);
    });

    it("never shows a 5xx body's detail, and falls back for a 4xx without one", async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ detail: "stack trace at line 4" }), { status: 500 }),
        );
        await expect(getMfaAssurance()).rejects.toMatchObject({
            status: 500,
            code: null,
            requestId: null,
            message: "Authentication could not be completed.",
        });

        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ detail: 42, code: 7 }), { status: 400 }),
        );
        await expect(getMfaAssurance()).rejects.toMatchObject({
            status: 400,
            code: null,
            message: "Authentication could not be completed.",
        });
    });
});
