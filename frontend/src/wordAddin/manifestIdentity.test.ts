import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The add-in Id of the original product's manifest. Pandian must not reuse it:
// Office identifies an add-in by this Id.
const ORIGINAL_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("word-addin/manifest.xml", () => {
    const manifest = readFileSync(
        path.resolve(__dirname, "../../../word-addin/manifest.xml"),
        "utf8",
    );
    const id = /<Id>([^<]+)<\/Id>/.exec(manifest)?.[1];

    it("has its own random GUID, not the original product's", () => {
        expect(id).toMatch(GUID);
        expect(id).not.toBe(ORIGINAL_ID);
    });

    it("names Pandian as the provider", () => {
        expect(manifest).toContain("<ProviderName>Pandian</ProviderName>");
    });
});
