// US legal copy fitness test — the product researches Indian case law.
//
// The case-law connector used to be a US service. Its name and its US legal
// wording ("U.S.", federal and circuit courts, SCOTUS, opinion clusters) must
// not reach anything a user sees in the web app, the shared UI package or the
// Word add-in. The scan reads every non-test source file with the TypeScript
// parser and checks the text a user can see: string literals, template
// literal text and JSX text. Comments and identifiers are not copy and are
// ignored.
//
// The old connector name is assembled at runtime so this file does not carry it.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FRONTEND = resolve(__dirname, "../..");
const REPO = resolve(FRONTEND, "..");
const ROOTS = [
    join(FRONTEND, "src"),
    join(REPO, "packages/ui/src"),
    join(REPO, "word-addin/src"),
];

const rel = (file: string) => relative(REPO, file).split(sep).join("/");

const isTestFile = (file: string) =>
    /\.(test|spec)\.tsx?$/.test(file) ||
    /\.stories\.tsx?$/.test(file) ||
    file.split(sep).includes("__tests__");

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        if (name === "node_modules") continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
        else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts") && !isTestFile(full))
            out.push(full);
    }
    return out;
}

const OLD_NAME = ["court", "listener"].join("");

const BANNED: { label: string; pattern: RegExp }[] = [
    { label: "U.S.", pattern: /\bU\.\s?S\.(?!\w)/ },
    { label: "federal court", pattern: /\bfederal\s+(court|circuit|judge|district)/i },
    { label: "circuit court", pattern: /\bcircuit\s+courts?\b|\b\d+(st|nd|rd|th)\s+Cir\b/i },
    { label: "SCOTUS", pattern: /\bSCOTUS\b/i },
    { label: "opinion cluster", pattern: /\bopinion\s+clusters?\b/i },
    { label: "old connector name", pattern: new RegExp(["court", "\\s*", "listener"].join(""), "i") },
    { label: "old connector host", pattern: new RegExp(`${OLD_NAME}\\.com`, "i") },
];

type Finding = { file: string; line: number; label: string; text: string };

function scanSource(text: string, name: string): Finding[] {
    const sf = ts.createSourceFile(
        name,
        text,
        ts.ScriptTarget.Latest,
        true,
        name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const findings: Finding[] = [];
    const check = (node: ts.Node, value: string) => {
        for (const { label, pattern } of BANNED) {
            if (pattern.test(value)) {
                findings.push({
                    file: name,
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                    label,
                    text: value.trim().slice(0, 120),
                });
            }
        }
    };
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
        if (
            ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddle(node) ||
            ts.isTemplateTail(node)
        ) {
            check(node, node.text);
        } else if (ts.isJsxText(node)) {
            check(node, node.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return findings;
}

describe("the scanner", () => {
    it.each([
        ['const a = "Search U.S. case law";', "U.S."],
        ["const a = `Ask the ${x} federal court`;", "federal court"],
        ['const a = <p>Ninth circuit court rulings</p>;', "circuit court"],
        ['const a = "SCOTUS";', "SCOTUS"],
        ['const a = "Fetch the opinion cluster";', "opinion cluster"],
        [`const a = "${["Court", "Listener"].join("")}";`, "old connector name"],
        [`const a = "${["court", " listener"].join("")}";`, "old connector name"],
        [`const a = "https://www.${OLD_NAME}.com/api";`, "old connector host"],
    ])("finds %s", (code, label) => {
        expect(scanSource(code, "x.tsx").map((f) => f.label)).toContain(label);
    });

    it.each([
        "// U.S. legacy: SCOTUS opinion cluster",
        "const usCaseHref = 1;",
        'const a = "Supreme Court of India";',
        'const a = "Use this for focus";',
        'const a = "status";',
        'const a = "Delhi High Court";',
    ])("ignores %s", (code) => {
        expect(scanSource(code, "x.tsx")).toEqual([]);
    });
});

describe("no US legal copy in what users see", () => {
    const files = ROOTS.flatMap(sourceFiles);

    it("scans the web app, the shared UI and the add-in", () => {
        const roots = new Set(files.map((f) => rel(f).split("/").slice(0, 2).join("/")));
        expect(roots).toContain("frontend/src");
        expect(roots).toContain("packages/ui");
        expect(roots).toContain("word-addin/src");
    });

    it("has none in any source file", () => {
        const findings = files.flatMap((file) =>
            scanSource(readFileSync(file, "utf8"), rel(file)),
        );
        expect(
            findings.map((f) => `${f.file}:${f.line} [${f.label}] ${f.text}`),
        ).toEqual([]);
    });
});
