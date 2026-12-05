import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_URL, siteUrl } from "./siteUrl";

describe("siteUrl", () => {
    it("defaults to the local app", () => {
        expect(siteUrl({}).href).toBe(`${DEFAULT_SITE_URL}/`);
        expect(siteUrl({ FRONTEND_URL: "  " }).href).toBe(`${DEFAULT_SITE_URL}/`);
    });

    it("uses FRONTEND_URL when it is set", () => {
        expect(siteUrl({ FRONTEND_URL: "https://pandian.firm.test" }).href).toBe(
            "https://pandian.firm.test/",
        );
    });

    it.each([
        "not a url",
        "ftp://files.test",
        "javascript:alert(1)",
        "https://user:secret@pandian.firm.test",
        "https://user@pandian.firm.test",
    ])(
        "ignores %s",
        (FRONTEND_URL) => {
            expect(siteUrl({ FRONTEND_URL }).href).toBe(`${DEFAULT_SITE_URL}/`);
        },
    );

    it("resolves the share image against it", () => {
        expect(new URL("/link-image.jpg", siteUrl({ FRONTEND_URL: "https://pandian.firm.test" })).href).toBe(
            "https://pandian.firm.test/link-image.jpg",
        );
    });
});
