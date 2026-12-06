// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as proxyModule from "./proxy";
import { proxy } from "./proxy";

// Edge cases for the web app's DNS-rebinding guard (A2c, ADR-19). The happy
// paths live in proxy.test.ts; this file attacks proxy coverage, where the
// Host is read from, the Host parser and the single-user switch.
//
// In a running Next server the proxy receives a request whose URL is built from
// the server's own hostname and port (next-server.js runMiddleware), so
// nextUrl.host never carries the browser's Host: only the `host` header does.

const FRONTEND_DIR = path.resolve(__dirname, "..");
const MESSAGE = "This server only answers requests addressed to a local name.";

type Init = { method?: string; headers?: Record<string, string>; body?: string };

/** A request as Next hands it to the proxy: URL from the server, Host from the browser. */
const request = (pathAndQuery: string, host: string | null, init: Init = {}) =>
    new NextRequest(`http://localhost:3000${pathAndQuery}`, {
        method: init.method,
        body: init.body,
        headers: { ...(host === null ? {} : { host }), ...init.headers },
    });

const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";

afterEach(() => vi.unstubAllEnvs());

describe("proxy coverage: every request kind reaches the guard", () => {
    it("exports no `config`, so no matcher excludes any path", () => {
        expect(Object.keys(proxyModule)).toEqual(["proxy"]);
        expect(proxyModule).not.toHaveProperty("config");
    });

    it("is the only request interceptor Next will load (no middleware file beside it)", () => {
        expect(existsSync(path.join(FRONTEND_DIR, "src", "proxy.ts"))).toBe(true);
        // With a src/ directory Next loads src/proxy.ts; a second file at the
        // root or a legacy middleware file would either be ignored or replace it.
        for (const rel of ["proxy.ts", "proxy.js", "middleware.ts", "middleware.js", "src/middleware.ts", "src/middleware.js"]) {
            expect(existsSync(path.join(FRONTEND_DIR, rel)), rel).toBe(false);
        }
    });

    it("declares no runtime override or matcher in the source", () => {
        const source = readFileSync(path.join(FRONTEND_DIR, "src", "proxy.ts"), "utf8");
        expect(source).not.toMatch(/\bmatcher\b/);
        expect(source).not.toMatch(/export\s+const\s+(config|runtime)\b/);
    });

    it.each<[string, string, Init]>([
        ["RSC navigation (RSC header)", "/assistant", { headers: { rsc: "1" } }],
        ["RSC fetch (?_rsc=)", "/assistant?_rsc=abc12", { headers: { rsc: "1", "next-router-state-tree": "%5B%5D" } }],
        ["router prefetch", "/projects?_rsc=x", { headers: { rsc: "1", "next-router-prefetch": "1" } }],
        ["segment prefetch", "/assistant", { headers: { rsc: "1", "next-router-segment-prefetch": "/_tree" } }],
        ["server action", "/assistant", { method: "POST", headers: { "next-action": "7f00aa", "content-type": "text/plain" }, body: "[]" }],
        ["static chunk", "/_next/static/chunks/main.js", {}],
        ["image optimizer (local)", "/_next/image?url=%2Fpandian.png&w=64&q=75", {}],
        ["image optimizer (remote)", "/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75", {}],
        ["public file", "/favicon.ico", {}],
        ["robots", "/robots.txt", {}],
        ["sitemap (rewritten to /api after the proxy)", "/sitemap.xml", {}],
        ["removed sign-in page", "/login", {}],
        ["data route", "/_next/data/build/index.json", {}],
    ])("refuses %s for a foreign Host", async (_label, pathAndQuery, init) => {
        const res = proxy(request(pathAndQuery, "evil.example", init));
        expect(res.status).toBe(421);
        expect(passes(res)).toBe(false);
        expect(res.headers.get("x-middleware-rewrite")).toBeNull();
        expect(res.headers.get("location")).toBeNull();
        expect(await res.text()).not.toContain("evil");
    });

    it.each<[string, Init]>([
        ["/api", {}],
        ["/api/", {}],
        ["/api/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
        ["/api/mcp?x=1", { method: "GET", headers: { accept: "text/event-stream" } }],
        ["/api/projects/1/documents", { method: "DELETE" }],
        ["/monitoring", { method: "POST", body: "envelope" }],
        ["/monitoring/", {}],
    ])("answers the fixed JSON 421 on %s", async (pathAndQuery, init) => {
        const res = proxy(request(pathAndQuery, "evil.example:3000", init));
        expect(res.status).toBe(421);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect(await res.json()).toEqual({ code: "host_not_allowed", detail: MESSAGE });
    });

    it.each(["/apix", "/apis/mcp", "/API/mcp", "/a/api/mcp"])("answers %s, which is not the gateway, with plain text", async (p) => {
        const res = proxy(request(p, "evil.example"));
        expect(res.status).toBe(421);
        expect(res.headers.get("content-type")).toContain("text/plain");
    });

    it("never echoes the Host, in the body or any header", async () => {
        const host = "<script>alert(1)</script>.evil.example";
        for (const p of ["/", "/api/mcp", "/monitoring"]) {
            const res = proxy(request(p, host));
            expect(res.status).toBe(421);
            expect(await res.text()).not.toMatch(/script|evil/);
            for (const [, value] of res.headers) expect(value).not.toMatch(/script|evil/);
        }
    });

    it("sets no cookie and no redirect on a refusal", () => {
        const res = proxy(request("/assistant", "evil.example"));
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-middleware-next")).toBeNull();
    });
});

describe("proxy reads the Host header, nothing derived from it", () => {
    it("ignores the request URL's host in both directions", () => {
        // Absolute-form request lines and Next's own URL construction can put a
        // name in the URL that differs from Host.
        const foreignHeader = new NextRequest("http://localhost:3000/api/mcp", { headers: { host: "evil.example" } });
        expect(proxy(foreignHeader).status).toBe(421);
        const localHeader = new NextRequest("http://evil.example/api/mcp", { headers: { host: "localhost:3000" } });
        expect(passes(proxy(localHeader))).toBe(true);
    });

    it.each([
        ["x-forwarded-host", "localhost"],
        ["x-forwarded-host", "localhost:3000, evil.example"],
        ["forwarded", "host=localhost;proto=http"],
        ["x-original-host", "localhost"],
        ["x-host", "127.0.0.1"],
        ["x-forwarded-server", "localhost"],
        [":authority", "localhost:3000"],
    ])("a foreign Host stays refused when %s says %j", (name, value) => {
        let headers: Record<string, string>;
        try {
            new Headers({ [name]: value });
            headers = { host: "evil.example", [name]: value };
        } catch {
            // ":authority" is not a valid HTTP/1 header name; Next's server is HTTP/1.
            headers = { host: "evil.example" };
        }
        const req = new NextRequest("http://localhost:3000/assistant", { headers });
        expect(proxy(req).status).toBe(421);
    });

    it("a local Host passes even when forwarding headers name a foreign host (they are not read)", () => {
        const req = new NextRequest("http://localhost:3000/assistant", {
            headers: { host: "localhost:3000", "x-forwarded-host": "evil.example", forwarded: "host=evil.example" },
        });
        expect(passes(proxy(req))).toBe(true);
    });

    it("refuses an empty or whitespace-only Host", () => {
        for (const host of ["", " ", "\t"]) {
            expect(proxy(request("/assistant", host)).status, JSON.stringify(host)).toBe(421);
        }
    });
});

describe("Host variants through the proxy (single-user mode)", () => {
    it.each([
        "localhost",
        "localhost:3000",
        "localhost:42813",
        "LocalHost:3000",
        "localhost.:3000",
        "127.0.0.1",
        "127.0.0.1:3000",
        "127.0.0.1.",
        "[::1]",
        "[::1]:3000",
        "::1",
        "[::1]:",
    ])("lets %j through", (host) => {
        expect(passes(proxy(request("/assistant", host)))).toBe(true);
    });

    it.each([
        "evil.localhost",
        "localhost.evil.example",
        "localhost.evil.example.",
        "localhost..",
        "127.0.0.1.nip.io",
        "127.1",
        "2130706433",
        "0x7f000001",
        "127.000.000.001",
        "0.0.0.0",
        "0.0.0.0:3000",
        "[::]:3000",
        "[0:0:0:0:0:0:0:1]:3000",
        "[::ffff:127.0.0.1]:3000",
        "::ffff:127.0.0.1",
        "[::1:3000",
        "::1:3000",
        "localhost:3000:3000",
        "user@localhost",
        "localhost@evil.example",
        "localhost/evil",
        "localhost evil",
        "localhost,evil.example",
        "evil.example, localhost",
        "localhost%2eevil.example",
        "xn--localhost-",
        "host.docker.internal",
        "backend",
        "frontend:3000",
    ])("refuses %j", (host) => {
        expect(proxy(request("/assistant", host)).status).toBe(421);
    });

    // Lenient parser: text after "]" or after a port colon is ignored. A browser
    // cannot produce these Host values (the URL would not parse), so a rebinding
    // page cannot use them; a non-browser client can set any Host anyway.
    it.each(["[::1]evil.example", "localhost:evil.example"])("documents lenient parsing: %j is read as a local name", (host) => {
        expect(passes(proxy(request("/assistant", host)))).toBe(true);
    });
});

describe("PANDIAN_SINGLE_USER switch", () => {
    it("is on when the variable is unset (desktop app does not set it)", () => {
        vi.stubEnv("PANDIAN_SINGLE_USER", undefined);
        expect(proxy(request("/api/mcp", "evil.example")).status).toBe(421);
    });

    it.each(["", " ", "0 ", " 0", "00", "false", "off", "no", "O", "0​"])("stays on for %j", (value) => {
        vi.stubEnv("PANDIAN_SINGLE_USER", value);
        expect(proxy(request("/api/mcp", "evil.example")).status).toBe(421);
    });

    it("is off only for exactly \"0\", on every path, with or without a Host", () => {
        vi.stubEnv("PANDIAN_SINGLE_USER", "0");
        for (const p of ["/", "/api/mcp", "/monitoring", "/_next/static/x.js", "/_next/image?url=%2Fa.png&w=8&q=1"]) {
            expect(passes(proxy(request(p, "app.firm.example"))), p).toBe(true);
            expect(passes(proxy(request(p, null))), p).toBe(true);
        }
    });

    it("reads the environment per request, not once at import", () => {
        expect(proxy(request("/assistant", "pandian.lan")).status).toBe(421);
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "pandian.lan");
        expect(passes(proxy(request("/assistant", "pandian.lan")))).toBe(true);
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "");
        expect(proxy(request("/assistant", "pandian.lan")).status).toBe(421);
        vi.stubEnv("PANDIAN_SINGLE_USER", "0");
        expect(passes(proxy(request("/assistant", "pandian.lan")))).toBe(true);
    });
});

describe("PANDIAN_ALLOWED_HOSTS through the proxy", () => {
    it("a listed name admits neither subdomains nor look-alikes", () => {
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "pandian.lan");
        for (const host of ["a.pandian.lan", "pandian.lan.evil.example", "pandian.la", "xpandian.lan"]) {
            expect(proxy(request("/api/mcp", host)).status, host).toBe(421);
        }
        expect(passes(proxy(request("/api/mcp", "PANDIAN.LAN.:3000")))).toBe(true);
    });

    it("wildcards and leading dots are literal, not patterns", () => {
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "*, *.lan, .pandian.lan");
        for (const host of ["evil.example", "a.lan", "x.pandian.lan", "pandian.lan"]) {
            expect(proxy(request("/assistant", host)).status, host).toBe(421);
        }
    });

    it("an unparseable or empty list adds nothing and cannot remove the local names", () => {
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", ",, ,http://,https://[bad/");
        expect(proxy(request("/assistant", "evil.example")).status).toBe(421);
        expect(passes(proxy(request("/assistant", "localhost:3000")))).toBe(true);
    });

    it("a URL entry contributes its hostname only, not credentials or path", () => {
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "https://user:pw@firm.example:8443/app");
        expect(passes(proxy(request("/assistant", "firm.example")))).toBe(true);
        for (const host of ["user", "firm.example/app", "user:pw@firm.example"]) {
            expect(proxy(request("/assistant", host)).status, host).toBe(421);
        }
    });
});

describe("desktop app readiness probe", () => {
    // desktop/src/local/supervisor.js waits for GET `${FRONTEND_URL}/login` with
    // FRONTEND_URL from desktop/src/local/config.js; Node's http.get sends the
    // URL's host:port as Host, and the desktop spawns the server without
    // PANDIAN_SINGLE_USER (guard on) or PANDIAN_ALLOWED_HOSTS.
    const repoRoot = path.resolve(FRONTEND_DIR, "..");
    const config = readFileSync(path.join(repoRoot, "desktop", "src", "local", "config.js"), "utf8");

    it("probes a Host the guard accepts with no extra configuration", () => {
        const match = /const FRONTEND_URL = `http:\/\/([^:/`$]+):\$\{PORTS\.frontend\}`/.exec(config);
        expect(match, "FRONTEND_URL shape changed; update this test").not.toBeNull();
        vi.stubEnv("PANDIAN_SINGLE_USER", undefined);
        vi.stubEnv("PANDIAN_ALLOWED_HOSTS", undefined);
        for (const port of ["1", "3000", "42813", "65535"]) {
            const res = proxy(request("/login", `${match![1]}:${port}`));
            expect(passes(res), port).toBe(true);
        }
    });

    it("the probe from 127.0.0.1 also passes", () => {
        vi.stubEnv("PANDIAN_SINGLE_USER", undefined);
        expect(passes(proxy(request("/login", "127.0.0.1:42813")))).toBe(true);
    });

    it("the desktop does not turn the guard off for its frontend", () => {
        const supervisor = readFileSync(path.join(repoRoot, "desktop", "src", "local", "supervisor.js"), "utf8");
        expect(supervisor).not.toMatch(/PANDIAN_SINGLE_USER\s*:\s*["']0["']/);
    });
});
