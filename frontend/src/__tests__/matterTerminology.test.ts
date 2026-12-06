// Indian legal usage: a client engagement is a "matter", not a "project".
//
// The data model, routes and API keep the word (`/projects`, `project_id`,
// `Project` types, component names): only what a user reads changes. This scan
// reads every non-test source file in the web app, the shared UI package and
// the Word add-in with the TypeScript parser and checks the text a user can
// see: string literals, template literal text and JSX text. Comments and
// identifiers are not copy and are ignored.
//
// A string that is one identifier-like token ("projects", "project-closed",
// "project:abc", a route, a test id) is a key or a path, not copy, so it is
// skipped. Anything with a space in it, a capitalised single word ("Projects"),
// a JSX text node or a piece of a template literal is read by a person.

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

const WORD = /\bprojects?\b/i;

/**
 * Strings the scan cannot tell from copy, each with the reason it is not.
 * Add an entry only for a non-visible use; anything a user reads says "matter".
 */
const ALLOWED: { text: RegExp; why: string }[] = [
    { text: /^\s*\[(project assistant|projects)\]/, why: "console log tags, not shown in the UI" },
    { text: /SENTRY_DSN/, why: "a boot log line about a Sentry project, not a matter" },
    { text: /^Projects and Infrastructure$/, why: "a practice area of law (infrastructure projects), not the UI noun" },
    { text: /^Project Finance$/, why: "a practice area of law, not the UI noun" },
    {
        text: /^delete projects$/,
        why: "a hidden settings-search keyword so people who type the old word still find the entry; keywords are searched, never shown",
    },
];

type Finding = { file: string; line: number; text: string };

// A capitalised word, even with punctuation after it ("Projects:"), is a label.
const isIdentifierLike = (value: string) => {
    const t = value.trim();
    return !/^(Projects?|PROJECTS?)\W*$/.test(t) && /^[\w:./[\]-]+$/.test(t);
};
const isPath = (value: string) => /^\s*(\/|https?:|#|\.\/|\.\.\/|@)/.test(value);

/** A literal that is a branch of a ternary shown in JSX: {n === 1 ? "project" : "projects"}. */
function pickedInJsx(node: ts.Node): boolean {
    let child: ts.Node = node;
    let parent = node.parent;
    while (parent && ts.isConditionalExpression(parent) && parent.condition !== child) {
        child = parent;
        parent = parent.parent;
    }
    if (!parent || child === node || !ts.isJsxExpression(parent)) return false;
    // Shown as a child, or as an attribute a person reads; other attributes
    // ("scope", "kind") are keys.
    const holder = parent.parent;
    if (ts.isJsxAttribute(holder)) return VISIBLE_ATTRIBUTES.has(holder.name.getText());
    return true;
}

const VISIBLE_ATTRIBUTES = new Set([
    "title",
    "aria-label",
    "aria-description",
    "placeholder",
    "alt",
    "label",
    "description",
    "message",
]);

function scanSource(
    text: string,
    name: string,
    allowed: readonly { text: RegExp }[] = ALLOWED,
): Finding[] {
    const sf = ts.createSourceFile(
        name,
        text,
        ts.ScriptTarget.Latest,
        true,
        name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const findings: Finding[] = [];
    // "string": a literal, an id if it is one token. "template": a piece of a
    // template literal, which builds ids as well as sentences. "jsx": text on
    // screen, or a literal picked by a ternary inside JSX; never an id.
    const check = (node: ts.Node, value: string, kind: "string" | "template" | "jsx") => {
        if (!WORD.test(value) || isPath(value)) return;
        if (allowed.some(({ text: pattern }) => pattern.test(value.trim()))) return;
        if (kind === "string" && isIdentifierLike(value)) return;
        // Identifier-like pieces with no space ("project:", "new-project-")
        // are ids built by a template.
        if (kind === "template" && isIdentifierLike(value) && !/\s/.test(value)) return;
        findings.push({
            file: name,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            text: value.trim().replace(/\s+/g, " ").slice(0, 120),
        });
    };
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            const parent = node.parent;
            const isKey = ts.isPropertyAssignment(parent) && parent.name === node;
            if (!isKey && !ts.isLiteralTypeNode(parent))
                check(node, node.text, pickedInJsx(node) ? "jsx" : "string");
        } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
            check(node, node.text, "template");
        } else if (ts.isJsxText(node)) {
            check(node, node.text, "jsx");
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return findings;
}

describe("the scan", () => {
    const scan = (code: string) => scanSource(code, "x.tsx").map((f) => f.text);

    it("finds the word in copy of every kind", () => {
        expect(scan(`const a = "Open project";`)).toEqual(["Open project"]);
        expect(scan(`const a = "Projects";`)).toEqual(["Projects"]);
        expect(scan("const a = `delete ${n} project${s}`;")).toEqual(["project"]);
        expect(scan(`const a = <p>Back to projects</p>;`)).toEqual(["Back to projects"]);
        expect(scan(`const a = <input placeholder="Search projects…" />;`)).toEqual(["Search projects…"]);
        expect(scan(`const a = <input aria-label="Select project" />;`)).toEqual(["Select project"]);
    });

    it("leaves keys, paths, ids and other identifiers alone", () => {
        expect(scan(`const a = "projects"; const b = "/projects/1"; const c = "project-closed";`)).toEqual([]);
        expect(scan("const a = `project:${id}`; const b = `/projects/${id}`;")).toEqual([]);
        expect(scan(`const a = { project: 1, "projects": 2 }; type T = "project" | "projects";`)).toEqual([]);
        expect(scan(`// a project\nconst a = 1; /* projects */`)).toEqual([]);
        expect(scan(`import x from "./projects/Thing"; const a = project;`)).toEqual([]);
    });

    it("lets only the listed non-copy strings through", () => {
        expect(scan(`console.warn("[projects] failed to load");`)).toEqual([]);
        expect(scan(`const a = "Project Finance";`)).toEqual([]);
        expect(scan(`const a = "Project finance deals";`)).toEqual(["Project finance deals"]);
    });
});

describe("the scan, at its edges", () => {
    const scan = (code: string, name = "x.tsx") => scanSource(code, name).map((f) => f.text);

    it("flags a sentence, a count and a possessive", () => {
        expect(scan(`const a = "New project";`)).toEqual(["New project"]);
        expect(scan("const a = `${n} projects`;")).toEqual(["projects"]);
        expect(scan("const a = `Delete ${n} projects?`;")).toEqual(["projects?"]);
        expect(scan(`const a = "Project's members";`)).toEqual(["Project's members"]);
        expect(scan(`const a = "Leave the project's chat";`)).toEqual(["Leave the project's chat"]);
    });

    it("flags a capitalised single word in any case", () => {
        expect(scan(`const a = "Project";`)).toEqual(["Project"]);
        expect(scan(`const a = "PROJECTS";`)).toEqual(["PROJECTS"]);
    });

    it("flags a capitalised single word with trailing punctuation", () => {
        // A heading or a label such as "Projects:" is copy, not an id.
        expect(scan(`const a = "Projects:";`)).toEqual(["Projects:"]);
    });

    it("reads JSX text that is split over lines or around an expression", () => {
        expect(scan(`const a = (<p>\n    Create a new\n    project here\n</p>);`)).toEqual([
            "Create a new project here",
        ]);
        expect(scan(`const a = <p>{count} projects</p>;`)).toEqual(["projects"]);
        expect(scan(`const a = <p>Back to{" "}\n  projects</p>;`)).toEqual(["projects"]);
    });

    it("flags a lone lower-case word in JSX text", () => {
        // JSX text is always on screen; it is never a key or an id.
        expect(scan(`const a = <span>projects</span>;`)).toEqual(["projects"]);
    });

    it("flags a plural chosen by a ternary inside JSX", () => {
        expect(scan(`const a = <p>{n} {n === 1 ? "project" : "projects"}</p>;`)).toEqual([
            "project",
            "projects",
        ]);
    });

    it("flags the accessible-name and hint attributes", () => {
        expect(scan(`const a = <button title="Open project" />;`)).toEqual(["Open project"]);
        expect(scan(`const a = <button aria-label="Delete project" />;`)).toEqual(["Delete project"]);
        expect(scan(`const a = <input placeholder="Add project name" />;`)).toEqual(["Add project name"]);
        expect(scan(`const a = <img alt="Project icon" />;`)).toEqual(["Project icon"]);
    });

    it("scans .ts files as well as .tsx", () => {
        expect(scan(`export const label = "My projects";`, "x.ts")).toEqual(["My projects"]);
    });

    it("leaves routes, ids, test ids, imports and identifiers alone", () => {
        expect(scan(`const a = <div data-testid="new-project-button" />;`)).toEqual([]);
        expect(scan(`const a = <a href="/projects">x</a>;`)).toEqual([]);
        expect(scan("const a = `/projects/${id}/assistant`;")).toEqual([]);
        expect(scan(`const a = "https://example.test/projects/1";`)).toEqual([]);
        expect(scan(`export * from "./projects/index";`)).toEqual([]);
        expect(scan(`export { ProjectsOverview } from "../projects/ProjectsOverview";`)).toEqual([]);
        expect(scan(`const projectName = project.name; function openProject() {}`)).toEqual([]);
        expect(scan("const key = `project-delete:${id}`;")).toEqual([]);
        expect(scan(`const a = { projectId: "project_id" };`)).toEqual([]);
    });

    it("matches the whole word only", () => {
        expect(scan(`const a = "Projected costs"; const b = "subprojects list";`)).toEqual([]);
        expect(scan(`const a = "New matter"; const b = "Matters";`)).toEqual([]);
    });

    it("keeps the allowlist anchored to the exact phrase", () => {
        expect(scan(`const a = "Projects and Infrastructure";`)).toEqual([]);
        expect(scan(`const a = "  Project Finance ";`)).toEqual([]);
        expect(scan(`const a = "Projects and Infrastructure team";`)).toEqual([
            "Projects and Infrastructure team",
        ]);
        expect(scan(`const a = "Open a project";`)).toEqual(["Open a project"]);
        expect(scan(`console.info("[project assistant] ready");`)).toEqual([]);
        expect(scan(`const a = "See [projects] for more";`)).toEqual(["See [projects] for more"]);
    });

    it("reports the line a finding is on", () => {
        const [finding] = scanSource(`const a = 1;\n\nconst b = "New project";`, "x.ts");
        expect(finding.line).toBe(3);
    });
});

describe("the scan's reach", () => {
    it("reads files from every root, including the Word add-in", () => {
        for (const root of ROOTS) {
            expect(sourceFiles(root).length, rel(root)).toBeGreaterThan(0);
        }
        const files = ROOTS.flatMap(sourceFiles).map(rel);
        expect(files).toContain("word-addin/src/taskpane/components/documents/AddDocumentsModal.tsx");
        expect(files).toContain("frontend/src/app/components/shared/AppSidebar.tsx");
        expect(files.some((f) => isTestFile(f))).toBe(false);
    });

    it("needs every allowlist entry", () => {
        const unfiltered = ROOTS.flatMap(sourceFiles).flatMap((file) =>
            scanSource(readFileSync(file, "utf8"), rel(file), []),
        );
        const unused = ALLOWED.filter(
            ({ text: pattern }) => !unfiltered.some((f) => pattern.test(f.text)),
        ).map(({ text: pattern, why }) => `${pattern} (${why})`);
        expect(unused, "remove allowlist entries nothing needs").toEqual([]);
    });
});

describe("matter wording", () => {
    const files = ROOTS.flatMap(sourceFiles);

    it("never writes an article or plural the rename could have broken", () => {
        const broken = [
            /\ban matters?\b/i,
            /\bmatterss\b/i,
            /\bmatter matter\b/i,
            /\ba assistant\b/i,
        ];
        const hits = files.flatMap((file) => {
            const text = readFileSync(file, "utf8");
            return text
                .split("\n")
                .map((line, i) => ({ line, i }))
                .filter(({ line }) => broken.some((re) => re.test(line)))
                .map(({ line, i }) => `${rel(file)}:${i + 1}: ${line.trim()}`);
        });
        expect(hits).toEqual([]);
    });
});

describe("matter terminology", () => {
    it("never calls a matter a project in text a user can see", () => {
        const findings = ROOTS.flatMap(sourceFiles).flatMap((file) =>
            scanSource(readFileSync(file, "utf8"), rel(file)),
        );
        expect(
            findings.map((f) => `${f.file}:${f.line}: ${f.text}`),
            'say "matter", not "project", in visible text (or add a reasoned entry to ALLOWED)',
        ).toEqual([]);
    });

    it("names the unit of work in the main navigation", () => {
        const sidebar = readFileSync(join(FRONTEND, "src/app/components/shared/AppSidebar.tsx"), "utf8");
        expect(sidebar).toMatch(/"Matters"/);
        expect(sidebar).toMatch(/Recent Matters/);
    });
});
