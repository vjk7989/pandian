// @vitest-environment node
// Edge cases for the metadata base (B1, AC1): FRONTEND_URL is accepted only
// when it is a valid http(s) URL, and the share images resolve against it the
// way Next itself resolves them.

import { resolveUrl } from "next/dist/lib/metadata/resolvers/resolve-url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SITE_URL, siteUrl } from "./siteUrl";

const DEFAULT_HREF = `${DEFAULT_SITE_URL}/`;

describe("siteUrl edge cases", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("reads process.env.FRONTEND_URL when called without arguments", () => {
        vi.stubEnv("FRONTEND_URL", "https://pandian.firm.test");
        expect(siteUrl().href).toBe("https://pandian.firm.test/");
    });

    it("falls back to the default when process.env has no FRONTEND_URL", () => {
        vi.stubEnv("FRONTEND_URL", "");
        expect(siteUrl().href).toBe(DEFAULT_HREF);
    });

    it("treats an explicitly undefined FRONTEND_URL as unset", () => {
        expect(siteUrl({ FRONTEND_URL: undefined }).href).toBe(DEFAULT_HREF);
    });

    it("accepts a trailing slash", () => {
        expect(siteUrl({ FRONTEND_URL: "https://pandian.firm.test/" }).href).toBe(
            "https://pandian.firm.test/",
        );
    });

    it("trims surrounding whitespace, tabs and newlines", () => {
        expect(
            siteUrl({ FRONTEND_URL: " \t https://pandian.firm.test \n" }).href,
        ).toBe("https://pandian.firm.test/");
    });

    it("accepts an uppercase scheme and host, normalised to lowercase", () => {
        const url = siteUrl({ FRONTEND_URL: "HTTPS://PANDIAN.FIRM.TEST" });
        expect(url.protocol).toBe("https:");
        expect(url.href).toBe("https://pandian.firm.test/");
    });

    it("accepts plain http (local and private-network deployments)", () => {
        expect(siteUrl({ FRONTEND_URL: "http://10.0.0.5:3000" }).href).toBe(
            "http://10.0.0.5:3000/",
        );
    });

    it("accepts an IPv6 literal host with a port", () => {
        const url = siteUrl({ FRONTEND_URL: "http://[::1]:3000" });
        expect(url.hostname).toBe("[::1]");
        expect(url.port).toBe("3000");
    });

    it("keeps a sub-path deployment's path", () => {
        expect(siteUrl({ FRONTEND_URL: "https://firm.test/pandian" }).pathname).toBe(
            "/pandian",
        );
    });

    it.each([
        ["a scheme-less host:port", "localhost:3000"],
        ["a bare host", "pandian.firm.test"],
        ["a protocol-relative URL", "//pandian.firm.test"],
        ["javascript:", "javascript:alert(1)"],
        ["uppercase JAVASCRIPT:", "JAVASCRIPT:alert(1)"],
        ["ftp:", "ftp://files.test"],
        ["file:", "file:///etc/passwd"],
        ["data:", "data:text/html,<script>alert(1)</script>"],
        ["ws:", "ws://pandian.firm.test"],
        ["a scheme with no host", "http://"],
        ["a relative path", "/app"],
    ])("rejects %s and uses the default", (_label, FRONTEND_URL) => {
        expect(siteUrl({ FRONTEND_URL }).href).toBe(DEFAULT_HREF);
    });

    it("returns a fresh URL each call, so a caller's mutation cannot leak", () => {
        const first = siteUrl({});
        first.pathname = "/mutated";
        expect(siteUrl({}).href).toBe(DEFAULT_HREF);

        const env = { FRONTEND_URL: "https://pandian.firm.test" };
        const configured = siteUrl(env);
        configured.hostname = "evil.test";
        expect(siteUrl(env).href).toBe("https://pandian.firm.test/");
    });
});

describe("share images resolve against the metadata base (Next's resolver)", () => {
    it.each([
        ["https://pandian.firm.test", "https://pandian.firm.test/link-image.jpg"],
        ["https://pandian.firm.test/", "https://pandian.firm.test/link-image.jpg"],
        ["https://firm.test/pandian", "https://firm.test/pandian/link-image.jpg"],
        ["https://firm.test/pandian/", "https://firm.test/pandian/link-image.jpg"],
        ["http://[::1]:3000", "http://[::1]:3000/link-image.jpg"],
        ["javascript:alert(1)", `${DEFAULT_SITE_URL}/link-image.jpg`],
        ["", `${DEFAULT_SITE_URL}/link-image.jpg`],
    ])("FRONTEND_URL=%j -> %s", (FRONTEND_URL, expected) => {
        const resolved = resolveUrl("/link-image.jpg", siteUrl({ FRONTEND_URL }));
        expect(resolved?.href).toBe(expected);
    });

    it("resolves the OpenGraph page url '/' to the site root", () => {
        expect(
            resolveUrl("/", siteUrl({ FRONTEND_URL: "https://pandian.firm.test" }))?.href,
        ).toBe("https://pandian.firm.test/");
    });
});
