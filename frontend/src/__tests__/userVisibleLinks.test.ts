// @vitest-environment node
// B1, AC2 and AC4: no shipped string points at the placeholder domain, a
// support mailbox, or the original product's sites, and the support tracker
// URL is written in exactly one place. String literals, template text and JSX
// text are read through the TypeScript AST, so comments do not count.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "../../..");
// Built at runtime: the brand-rename scan forbids the original name in source.
const OLD = ["mi", "ke"].join("");

const SOURCE_ROOTS = [
    "frontend/src",
    "packages/client/src",
    "packages/ui/src",
    "packages/contracts/src",
    "word-addin/src",
    "desktop/src",
];
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /(?:\.test|\.spec)\.[cm]?[jt]sx?$|[\\/]__tests__[\\/]|\.d\.ts$/;

function walk(dir: string, out: string[]): void {
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return;
    }
    for (const name of entries) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (SOURCE_EXT.test(name) && !TEST_FILE.test(full)) out.push(full);
    }
}

interface Literal {
    file: string; // repo-relative, forward slashes
    line: number;
    text: string;
}

function literalsIn(file: string): Literal[] {
    const source = readFileSync(file, "utf8");
    const kind = file.endsWith("x") ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
    const rel = path.relative(repoRoot, file).split(path.sep).join("/");
    const found: Literal[] = [];
    const visit = (node: ts.Node) => {
        if (
            ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddle(node) ||
            ts.isTemplateTail(node) ||
            ts.isJsxText(node)
        ) {
            found.push({
                file: rel,
                line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                text: node.text,
            });
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

const files: string[] = [];
for (const root of SOURCE_ROOTS) walk(path.join(repoRoot, root), files);
const literals = files.flatMap(literalsIn);

const where = (hits: Literal[]) => hits.map((h) => `${h.file}:${h.line} ${JSON.stringify(h.text)}`);

describe("user-visible links (source scan)", () => {
    it("scans a meaningful amount of source", () => {
        expect(files.length).toBeGreaterThan(200);
        expect(files.some((f) => f.includes(`${path.sep}word-addin${path.sep}`))).toBe(true);
        expect(files.some((f) => f.includes(`${path.sep}desktop${path.sep}`))).toBe(true);
    });

    it("never points at the placeholder pandian.example domain", () => {
        const hits = literals.filter(
            (l) =>
                /pandian\.example/i.test(l.text) &&
                // Desktop refuses the hosted placeholder as a self-hosted
                // server: that rule names the domain on purpose.
                !(l.file === "desktop/src/workspace.js" && l.text === "pandian.example"),
        );
        expect(where(hits)).toEqual([]);
    });

    it("has no mailto: support links (support is the issue tracker)", () => {
        const hits = literals.filter(
            (l) =>
                /mailto:/i.test(l.text) &&
                // Desktop routes any mailto: a model answer contains to the OS
                // mail client; that is protocol handling, not a link of ours.
                l.file !== "desktop/src/main.js",
        );
        expect(where(hits)).toEqual([]);
    });

    it("names no support mailbox", () => {
        const hits = literals.filter((l) => /\bsupport@/i.test(l.text));
        expect(where(hits)).toEqual([]);
    });

    it("never points at the original product's sites", () => {
        const hits = literals.filter((l) => {
            if (new RegExp(`${OLD}oss|openlegalproducts`, "i").test(l.text)) return true;
            if (!/open-legal-products/i.test(l.text)) return false;
            // ADR-8: the external workflows content repo is kept on purpose.
            if (new RegExp(`open-legal-products/${OLD}-workflows`, "i").test(l.text)) return false;
            // Upstream docs links are D-1's to replace.
            if (new RegExp(`github\\.com/open-legal-products/${OLD}/blob/main/docs/`, "i").test(l.text)) return false;
            return true;
        });
        expect(where(hits)).toEqual([]);
    });

    it("writes the support tracker URL in exactly one place (SUPPORT_URL)", () => {
        const hits = literals.filter((l) => /github\.com\/vjk7989\/pandian\/issues/i.test(l.text));
        expect(where(hits)).toHaveLength(1);
        expect(hits[0].file).toBe("packages/client/src/userError.ts");
        expect(hits[0].text).toBe("https://github.com/vjk7989/pandian/issues");
    });

    it("the scanner sees template and JSX text, not just plain strings", () => {
        const sf = ts.createSourceFile(
            "probe.tsx",
            "const a = `x ${1} https://pandian.example/y`; const b = <p>mail support@x.test</p>; // pandian.example",
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX,
        );
        const texts: string[] = [];
        const visit = (node: ts.Node) => {
            if (ts.isTemplateTail(node) || ts.isJsxText(node)) texts.push(node.text);
            ts.forEachChild(node, visit);
        };
        visit(sf);
        expect(texts).toEqual([" https://pandian.example/y", "mail support@x.test"]);
    });
});

describe("user-visible links (non-script files)", () => {
    it.each([
        "word-addin/manifest.xml",
        "word-addin/webpack.config.js",
        "word-addin/.env.example",
        "word-addin/scripts/dev.sh",
    ])("%s does not mention pandian.example or a support mailbox", (relative) => {
        const text = readFileSync(path.join(repoRoot, relative), "utf8");
        expect(text).not.toMatch(/pandian\.example|support@|mailto:/i);
    });

    it("the manifest's own URLs are local or https", () => {
        const text = readFileSync(path.join(repoRoot, "word-addin/manifest.xml"), "utf8");
        const urls = [...text.matchAll(/DefaultValue="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) {
            if (/^http:\/\//.test(url)) expect(url).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1)/);
        }
        expect(text).not.toMatch(new RegExp(`${OLD}oss|open-legal-products`, "i"));
    });
});
