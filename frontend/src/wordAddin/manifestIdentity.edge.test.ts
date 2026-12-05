import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// B1, AC3: the add-in manifest has its own valid GUID and nothing else in it
// changed. Parsed with the jsdom DOMParser this suite already runs under.

const repoRoot = path.resolve(__dirname, "../../..");
const MANIFEST = "word-addin/manifest.xml";
const ORIGINAL_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const GUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID_LINE = /^\s*<Id>[^<]*<\/Id>\s*$/;

const text = readFileSync(path.join(repoRoot, MANIFEST), "utf8");

function parse(xml: string): Document {
    return new DOMParser().parseFromString(xml, "application/xml");
}

/** The manifest with its <Id> line removed, line endings normalised. */
function withoutId(xml: string): string {
    return xml
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => !ID_LINE.test(line))
        .join("\n");
}

function gitShow(rev: string): string | null {
    const result = spawnSync("git", ["show", `${rev}:${MANIFEST}`], {
        cwd: repoRoot,
        encoding: "utf8",
    });
    return result.status === 0 ? result.stdout : null;
}

describe("word-addin/manifest.xml identity", () => {
    const doc = parse(text);
    const root = doc.documentElement;

    it("is well-formed XML with an OfficeApp root", () => {
        expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
        expect(root.localName).toBe("OfficeApp");
    });

    it("has exactly one <Id>, a direct child of the root", () => {
        const ids = doc.getElementsByTagName("Id");
        expect(ids).toHaveLength(1);
        expect(ids[0].parentNode).toBe(root);
        expect(text.match(/<Id>/g)).toHaveLength(1);
    });

    it("is a lowercase RFC 4122 v4 GUID with no surrounding whitespace", () => {
        const id = doc.getElementsByTagName("Id")[0].textContent ?? "";
        expect(id).toBe(id.trim());
        expect(id).toMatch(GUID_V4);
        expect(id).toBe(id.toLowerCase());
    });

    it("is neither the original placeholder nor a nil/max GUID", () => {
        const id = doc.getElementsByTagName("Id")[0].textContent ?? "";
        expect(id.toLowerCase()).not.toBe(ORIGINAL_ID);
        expect(id).not.toBe("00000000-0000-0000-0000-000000000000");
        expect(id.toLowerCase()).not.toBe("ffffffff-ffff-ffff-ffff-ffffffffffff");
    });

    it("keeps the <Id> before <Version>, as the Office schema orders them", () => {
        const names = Array.from(root.children).map((el) => el.localName);
        expect(names.indexOf("Id")).toBeGreaterThanOrEqual(0);
        expect(names.indexOf("Id")).toBeLessThan(names.indexOf("Version"));
    });

    it("rejects malformed GUIDs (the format check is not vacuous)", () => {
        for (const bad of [
            ORIGINAL_ID, // version nibble 7, not 4
            "75b2b6c4-f16e-4806-c755-86a5df0711ba", // variant nibble c
            "75b2b6c4f16e480686a5df0711ba",
            "{75b2b6c4-f16e-4806-a755-86a5df0711ba}",
            "75b2b6c4-f16e-4806-a755-86a5df0711b",
            "",
        ]) {
            expect(bad).not.toMatch(GUID_V4);
        }
    });

    it("changes nothing in the manifest except the <Id> line, relative to HEAD", () => {
        const head = gitShow("HEAD");
        if (head === null) return; // No git checkout (e.g. a source tarball).
        expect(withoutId(text)).toBe(withoutId(head));
        expect(text.replace(/\r\n/g, "\n").split("\n")).toHaveLength(
            head.replace(/\r\n/g, "\n").split("\n").length,
        );
    });

    it("strips only the <Id> line when comparing (the comparison is not vacuous)", () => {
        const changed = text.replace("<Version>", "<Version >");
        expect(withoutId(changed)).not.toBe(withoutId(text));
        const otherId = text.replace(/<Id>[^<]*<\/Id>/, `<Id>${ORIGINAL_ID}</Id>`);
        expect(withoutId(otherId)).toBe(withoutId(text));
    });
});
