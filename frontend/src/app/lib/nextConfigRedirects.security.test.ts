import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { beforeAll, describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";

// Single-user local mode removed Settings > Security (password, MFA). A
// bookmark to it, or to one of its anchors or old sub-paths, lands on "/".
// Matched the way Next matches custom redirects, as in
// nextConfigRedirects.edges.test.ts.

type Redirect = { source: string; destination: string; permanent?: boolean; statusCode?: number };

let redirects: Redirect[] = [];
beforeAll(async () => {
    redirects = (await nextConfig.redirects!()) as Redirect[];
});

function resolveRedirect(url: string): Redirect | null {
    const pathname = url.split(/[?#]/)[0] || "/";
    for (const r of redirects) {
        const match = getPathMatch(r.source, { removeUnnamedParams: true, strict: true });
        if (match(pathname) !== false) return r;
    }
    return null;
}

describe("the removed Security settings page", () => {
    it.each([
        "/settings/security",
        "/settings/security/",
        "/settings/security/x",
        "/settings/security/x/",
        "/settings/security/mfa/enroll",
        "/settings/security?tab=mfa",
        "/settings/security#password",
        "/settings/security/#multi-factor-authentication",
    ])("%s redirects to / temporarily", (url) => {
        const r = resolveRedirect(url);
        expect(r, url).not.toBeNull();
        expect(r!.destination).toBe("/");
        // A 308 would be cached by browsers and outlive a mode change.
        expect(r!.permanent).toBe(false);
        expect(r!.statusCode).toBeUndefined();
    });

    it.each([
        "/settings",
        "/settings/",
        "/settings/account",
        "/settings/account#email",
        "/settings/privacy-data",
        "/settings/securityx",
        "/settings/security-keys",
        "/settingssecurity",
        "/security",
        "/",
    ])("%s is not redirected", (url) => {
        expect(resolveRedirect(url), url).toBeNull();
    });

    it("has exactly one exact rule and one sub-path rule for it", () => {
        const rules = redirects.filter((r) => r.source === "/settings/security" || r.source.startsWith("/settings/security/"));
        expect(rules).toHaveLength(2);
        for (const r of rules) {
            expect(r.destination).toBe("/");
            expect(r.permanent).toBe(false);
        }
    });

    it("never redirects /settings itself, by any rule", () => {
        expect(redirects.some((r) => r.source === "/settings" || r.source === "/settings/:path*")).toBe(false);
    });
});
