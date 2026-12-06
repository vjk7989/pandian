import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// Indian legal usage: a client engagement is a "matter", not a "project".
//
// The web app and the Word add-in show a 4xx response's `detail` verbatim
// (describeError in packages/client/src/userError.ts, precedence 3), so the
// refusal and not-found sentences the API writes are copy a user reads. Routes,
// table names, codes and log labels keep the word; this scan reads only the
// strings that become a response `detail`:
//
// - `detail: "..."` (also `detail: x ?? "..."`), in a JSON body or a result;
// - the detail argument of `failure(kind, "...")` from lib/serviceResult;
// - exported `*_FORBIDDEN` / `*_MESSAGE` sentences that routes send as detail.

const SRC = path.resolve(__dirname, "..");
const rel = (file: string) => path.relative(SRC, file).split(path.sep).join("/");

const STRING = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60)`;
const CONTEXTS = [
    new RegExp(String.raw`\bdetail\s*:\s*(?:[\w?.]+\s*\?\?\s*)?` + STRING, "g"),
    new RegExp(String.raw`\bfailure\(\s*(?:"[a-z_]+"|\d{3})\s*,\s*` + STRING, "g"),
    new RegExp(String.raw`\bexport const [A-Z0-9_]+_(?:FORBIDDEN|MESSAGE)\s*=\s*` + STRING, "g"),
];
const WORD = /\bprojects?\b/i;

/** Sentences a person never sees through the product UI, each with why. */
const ALLOWED: { text: RegExp; why: string }[] = [
    {
        text: /^shared_with is no longer supported; use the project access endpoints\.$/,
        why: "an API-contract refusal for a retired field the web app never sends; it names an endpoint",
    },
    {
        text: /^Failed to build project export manifest$/,
        why: "a 500 body; the API client replaces every 5xx detail with a safe line",
    },
    {
        text: /^Failed to resolve the project's organization$/,
        why: "the database-error fallback of resolveContentOrgId; its callers return it as an internal error",
    },
];

type Finding = { file: string; line: number; text: string };

function scanSource(
    text: string,
    file: string,
    allowed: readonly { text: RegExp }[] = ALLOWED,
): Finding[] {
    const findings: Finding[] = [];
    for (const context of CONTEXTS) {
        for (const match of text.matchAll(context)) {
            const literal = match[1];
            const value = literal.slice(1, -1);
            if (!WORD.test(value)) continue;
            if (allowed.some(({ text: pattern }) => pattern.test(value))) continue;
            const offset = (match.index ?? 0) + match[0].length - literal.length;
            findings.push({
                file,
                line: text.slice(0, offset).split("\n").length,
                text: value.replace(/\s+/g, " ").slice(0, 120),
            });
        }
    }
    return findings.sort((a, b) => a.line - b.line);
}

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "__tests__") continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
        else if (/\.ts$/.test(name) && !name.endsWith(".d.ts") && !name.endsWith(".test.ts"))
            out.push(full);
    }
    return out;
}

const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

describe("the detail scan", () => {
    const scan = (code: string) => scanSource(code, "x.ts").map((f) => f.text);

    it("finds the word in every shape a detail is written", () => {
        expect(scan(`res.status(404).json({ detail: "Project not found" });`)).toEqual(["Project not found"]);
        expect(scan(`return { ok: false, status: 404,\n  detail:\n    "You cannot share a project with yourself." };`)).toEqual([
            "You cannot share a project with yourself.",
        ]);
        expect(scan(`return failure("not_found", "Target project not found");`)).toEqual(["Target project not found"]);
        expect(scan(`return failure(\n  "forbidden",\n  'Only a project owner can do that.',\n);`)).toEqual([
            "Only a project owner can do that.",
        ]);
        expect(scan(`detail: error?.message ?? "Parent project not found",`)).toEqual(["Parent project not found"]);
        expect(scan("detail: `Leave ${name}'s project first.`,")).toEqual(["Leave ${name}'s project first."]);
        expect(scan(`export const DOCS_FORBIDDEN =\n  "You may not edit this project.";`)).toEqual([
            "You may not edit this project.",
        ]);
    });

    it("leaves logs, errors, routes, codes and matter copy alone", () => {
        expect(scan(`console.error("[projects/export] failed", err);`)).toEqual([]);
        expect(scan(`throw new Error("Failed to load user projects");`)).toEqual([]);
        expect(scan(`router.get("/projects/:projectId", handler);`)).toEqual([]);
        expect(scan(`res.status(409).json({ code: "project_closed", detail: "This matter is closed." });`)).toEqual([]);
        expect(scan(`return failure("not_found", "Matter not found");`)).toEqual([]);
        expect(scan(`const label = "project folder subtree";`)).toEqual([]);
        expect(scan(`return failure("conflict", "Projected totals changed");`)).toEqual([]);
    });

    it("lets only the listed sentence through, exactly", () => {
        expect(scan(`detail: "shared_with is no longer supported; use the project access endpoints."`)).toEqual([]);
        expect(scan(`detail: "shared_with is gone; ask the project owner."`)).toEqual([
            "shared_with is gone; ask the project owner.",
        ]);
    });

    it("reports the line of the sentence, not of the call", () => {
        const [finding] = scanSource(`return failure(\n  "forbidden",\n  "No project access.",\n);`, "x.ts");
        expect(finding.line).toBe(3);
    });
});

describe("matter terminology in API refusals", () => {
    const files = sourceFiles(SRC);

    it("reads the modules and the shared kernel", () => {
        const names = files.map(rel);
        expect(names).toContain("modules/projects/projects.routes.ts");
        expect(names).toContain("lib/serviceResult.ts");
        expect(names.some((name) => name.endsWith(".test.ts"))).toBe(false);
    });

    it("never calls a matter a project in a detail the UI shows", () => {
        const findings = files.flatMap((file) => scanSource(read(file), rel(file)));
        expect(
            findings.map((f) => `${f.file}:${f.line}: ${f.text}`),
            'say "matter", not "project", in a response detail (or add a reasoned entry to ALLOWED)',
        ).toEqual([]);
    });

    it("needs every allowlist entry", () => {
        const unfiltered = files.flatMap((file) => scanSource(read(file), rel(file), []));
        const unused = ALLOWED.filter(
            ({ text: pattern }) => !unfiltered.some((f) => pattern.test(f.text)),
        ).map(({ text: pattern, why }) => `${pattern} (${why})`);
        expect(unused).toEqual([]);
    });
});
