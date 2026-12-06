// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

// DNS rebinding: a hostile site whose name resolves to 127.0.0.1 reaches this
// server with its own name in Host. In single-user mode that request must not
// get a page or an /api answer (ADR-19).

const request = (path: string, host: string | null) =>
    new NextRequest(`http://localhost:3000${path}`, host === null ? {} : { headers: { host } });

afterEach(() => vi.unstubAllEnvs());

describe("web app host guard", () => {
    it.each(["/api/mcp", "/api/auth/session", "/monitoring"])("answers JSON 421 for Host evil.example on %s", async (path) => {
        const res = proxy(request(path, "evil.example:3000"));
        expect(res.status).toBe(421);
        expect(await res.json()).toEqual({
            code: "host_not_allowed",
            detail: "This server only answers requests addressed to a local name.",
        });
    });

    it.each(["/assistant", "/", "/settings/account", "/_next/static/chunk.js"])("answers plain-text 421 for Host evil.example on %s", async (path) => {
        const res = proxy(request(path, "evil.example"));
        expect(res.status).toBe(421);
        expect(res.headers.get("content-type")).toContain("text/plain");
        expect(await res.text()).not.toContain("evil");
    });

    it.each(["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST", "localhost."])("lets Host %s through", (host) => {
        const res = proxy(request("/assistant", host));
        expect(res.status).toBe(200);
        expect(res.headers.get("x-middleware-next")).toBe("1");
    });

    it("lets the desktop frontend URL and the dev server through", () => {
        expect(proxy(request("/login", "localhost:42813")).headers.get("x-middleware-next")).toBe("1");
        expect(proxy(request("/api/auth/session", "127.0.0.1:3000")).headers.get("x-middleware-next")).toBe("1");
    });

    it("refuses a missing Host and names that only look local", () => {
        for (const host of [null, "localhost.evil.example", "127.0.0.1.nip.io", "user@localhost"]) {
            expect(proxy(request("/assistant", host)).status, String(host)).toBe(421);
        }
    });

    it("does not trust X-Forwarded-Host", () => {
        const req = new NextRequest("http://localhost:3000/api/mcp", {
            headers: { host: "evil.example", "x-forwarded-host": "localhost" },
        });
        expect(proxy(req).status).toBe(421);
    });

    it("accepts the names PANDIAN_ALLOWED_HOSTS lists, including URL-form entries", () => {
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "pandian.lan, https://firm.example:8443/");
        for (const host of ["pandian.lan:3000", "firm.example", "FIRM.example:8443"]) {
            expect(proxy(request("/assistant", host)).headers.get("x-middleware-next"), host).toBe("1");
        }
        expect(proxy(request("/assistant", "evil.example")).status).toBe(421);
    });

    it("is off in multi-user mode", () => {
        vi.stubEnv("PANDIAN_SINGLE_USER", "0");
        expect(proxy(request("/assistant", "app.firm.example")).headers.get("x-middleware-next")).toBe("1");
    });

    it("is on for every value other than 0, including empty (Compose passes an empty one)", () => {
        for (const value of ["", "1", "false"]) {
            vi.stubEnv("PANDIAN_SINGLE_USER", value);
            expect(proxy(request("/assistant", "evil.example")).status, value).toBe(421);
        }
    });
});
