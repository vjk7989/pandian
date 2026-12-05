import { readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { beforeAll, describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";

// Match request paths the way Next matches custom redirects (path-to-regexp,
// unnamed params dropped, strict trailing delimiter), so the test asserts
// what a browser hitting the URL actually gets, not just the config shape.

type Redirect = { source: string; destination: string; permanent?: boolean; statusCode?: number };

const REMOVED = ["/login", "/signup", "/setup", "/forgot-password", "/reset-password", "/verify-mfa", "/auth/callback"];

let redirects: Redirect[] = [];
beforeAll(async () => {
    redirects = (await nextConfig.redirects!()) as Redirect[];
});

function stripQuery(url: string): string {
    return url.split(/[?#]/)[0] || "/";
}

/** The first redirect Next would apply to this URL, or null. */
function resolveRedirect(url: string): Redirect | null {
    const pathname = stripQuery(url);
    for (const r of redirects) {
        const match = getPathMatch(r.source, { removeUnnamedParams: true, strict: true });
        if (match(pathname) !== false) return r;
    }
    return null;
}

describe("redirects for removed sign-in pages", () => {
    it.each([
        ...REMOVED,
        "/login/sso",
        "/login/sso/extra",
        "/signup/check-email",
        "/auth/callback?code=x",
        "/auth/callback?code=x&state=y#frag",
        "/reset-password?token=abc",
        "/verify-mfa/step/2",
        "/forgot-password/sent",
        "/setup/admin",
    ])("%s goes to / with a temporary redirect", (url) => {
        const r = resolveRedirect(url);
        expect(r, url).not.toBeNull();
        expect(r!.destination).toBe("/");
        expect(r!.permanent).toBe(false);
        expect(r!.statusCode).toBeUndefined();
    });

    it.each([
        "/login/",
        "/signup/",
        "/auth/callback/",
        "/login/sso/",
    ])("%s (trailing slash; skipTrailingSlashRedirect means Next won't normalise it) still goes to /", (url) => {
        expect(resolveRedirect(url)?.destination).toBe("/");
    });

    it("is never permanent for any removed path (a 308 would be cached by browsers)", () => {
        const removedRules = redirects.filter((r) =>
            REMOVED.some((p) => r.source === p || r.source.startsWith(`${p}/`)),
        );
        expect(removedRules.length).toBe(REMOVED.length * 2);
        for (const r of removedRules) expect(r.permanent, r.source).toBe(false);
    });

    it.each([
        "/",
        "/assistant",
        "/settings",
        "/settings/security",
        "/settings-x",
        "/loginx",
        "/signups",
        "/setup-wizard",
        "/auth",
        "/auth/other",
        "/auth/callbacks",
        "/onboarding/profile",
        "/api/auth/login",
        "/api/auth/callback",
    ])("leaves %s alone", (url) => {
        expect(resolveRedirect(url)).toBeNull();
    });

    it("has no redirect loop: following redirects from each removed path ends without revisiting a path", () => {
        for (const start of [...REMOVED, "/login/sso", "/signup/check-email"]) {
            const seen = new Set<string>();
            let current = start;
            for (let hop = 0; hop < 10; hop++) {
                expect(seen.has(current), `loop via ${current} from ${start}`).toBe(false);
                seen.add(current);
                const r = resolveRedirect(current);
                if (!r) break;
                current = r.destination;
            }
            expect(resolveRedirect(current), `${start} never settles`).toBeNull();
        }
    });

    it("no redirect source or destination resolves to itself", () => {
        for (const r of redirects) {
            const match = getPathMatch(r.source, { removeUnnamedParams: true, strict: true });
            if (!r.destination.includes(":")) {
                expect(match(r.destination), `${r.source} -> ${r.destination}`).toBe(false);
            }
        }
    });

    it("keeps the existing /account -> /settings redirects", () => {
        expect(resolveRedirect("/account")).toMatchObject({ destination: "/settings", permanent: true });
        expect(resolveRedirect("/account/profile")).toMatchObject({ destination: "/settings/:path*" });
    });

    it("does not shadow any route the app still serves", () => {
        const app = resolve(__dirname, "..");
        const served: string[] = [];
        const walk = (dir: string) => {
            for (const e of readdirSync(dir, { withFileTypes: true })) {
                const full = join(dir, e.name);
                if (e.isDirectory()) walk(full);
                else if (/^(page|route)\.[jt]sx?$/.test(e.name)) {
                    const segs = relative(app, dir)
                        .split(sep)
                        .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@") && !s.startsWith("_"));
                    served.push(`/${segs.join("/")}`);
                }
            }
        };
        walk(app);
        expect(served.length).toBeGreaterThan(5);
        const shadowed = served
            .map((route) => route.replace(/\[\[?\.{0,3}([^\]]+)\]\]?/g, "x"))
            .filter((route) => {
                const r = resolveRedirect(route);
                return r !== null && r.destination === "/";
            });
        expect(shadowed).toEqual([]);
    });
});
