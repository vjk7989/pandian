// Date-locale fitness test — every user-visible date uses APP_LOCALE.
//
// The web app renders dates day-first in the Indian locale. The shared
// constant `APP_LOCALE` ("en-IN") lives in `@pandian/client`; a date call that
// omits the locale follows the browser instead (month-first for most US
// browsers) and a hard-coded "en-US" pins the old order. Neither shows up on
// a developer machine whose default locale is already en-IN, so this test
// reads the source.
//
// The rules, for every non-test file under frontend/src and packages/ui/src:
//
//   1. `x.toLocaleDateString(...)` and `x.toLocaleTimeString(...)` pass the
//      identifier `APP_LOCALE` as their first argument.
//   2. `x.toLocaleString(...)` on a date does the same. A numeric
//      `toLocaleString()` (a `.length` or an UPPER_CASE constant) is a count,
//      not a date, and is skipped.
//   3. `new Intl.DateTimeFormat(...)` / `Intl.DateTimeFormat(...)` passes
//      `APP_LOCALE`, except where it only reads the browser's time zone.
//   4. A file that passes `APP_LOCALE` imports it from `@pandian/client`, so a
//      local constant cannot drift from the shared one.
//   5. The literal "en-US" appears only at the allowlisted, non-date places.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { APP_LOCALE } from "@pandian/client";

const FRONTEND = resolve(__dirname, "../..");
const REPO = resolve(FRONTEND, "..");
const ROOTS = [join(FRONTEND, "src"), join(REPO, "packages/ui/src")];

const rel = (file: string) => relative(REPO, file).split(sep).join("/");

const isTestFile = (file: string) =>
    /\.(test|spec)\.tsx?$/.test(file) || file.split(sep).includes("__tests__");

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

// Calls that legitimately do not format a user-visible date. Key: file path
// relative to the repo root, then the exact source text of the call.
const CALL_ALLOWLIST: Record<string, string[]> = {
    // Reads the browser's IANA time zone for chat requests; formats nothing.
    "frontend/src/app/lib/pandianApi.ts": ["Intl.DateTimeFormat()"],
};

// Places where the literal "en-US" is not a date locale.
const EN_US_ALLOWLIST: Record<string, string> = {
    // Response-language option ids (the assistant's reply language).
    "frontend/src/app/lib/pandianApi.ts": "RESPONSE_STYLE_OPTIONS language id",
    // Display label for the same response-language option.
    "frontend/src/app/components/settings/ResponseStyleSection.tsx":
        "language label map key",
    // Intl.NumberFormat for model cost (US dollars), not a date.
    "frontend/src/app/components/settings/RouterSettingsSection.tsx":
        "Intl.NumberFormat cost formatter",
};

const DATE_METHODS = new Set(["toLocaleDateString", "toLocaleTimeString"]);

function isNumericReceiver(receiver: ts.Expression, sf: ts.SourceFile): boolean {
    const text = receiver.getText(sf);
    return /\.length$/.test(text) || /^[A-Z][A-Z0-9_]*$/.test(text) || ts.isNumericLiteral(receiver);
}

function isIntlDateTimeFormat(expr: ts.Expression, sf: ts.SourceFile): boolean {
    return expr.getText(sf).replace(/\s/g, "") === "Intl.DateTimeFormat";
}

type Finding = { file: string; line: number; call: string; reason: string };

function scanSource(text: string, name: string, allowed: string[] = []) {
    const sf = ts.createSourceFile(
        name,
        text,
        ts.ScriptTarget.Latest,
        true,
        name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const findings: Finding[] = [];
    const enUs: number[] = [];
    let usesAppLocale = false;
    let importsAppLocale = false;

    const check = (node: ts.Node, args: readonly ts.Expression[] | undefined, kind: string) => {
        const call = node.getText(sf).replace(/\s+/g, " ");
        if (allowed.includes(call)) return;
        const first = args?.[0];
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if (!first) {
            findings.push({ file: name, line, call, reason: `${kind} without a locale follows the browser` });
        } else if (!(ts.isIdentifier(first) && first.text === "APP_LOCALE")) {
            findings.push({ file: name, line, call, reason: `${kind} locale must be APP_LOCALE, not ${first.getText(sf)}` });
        } else {
            usesAppLocale = true;
        }
    };

    const visit = (node: ts.Node) => {
        if (
            ts.isImportDeclaration(node) &&
            ts.isStringLiteral(node.moduleSpecifier) &&
            node.moduleSpecifier.text === "@pandian/client" &&
            node.importClause?.namedBindings &&
            ts.isNamedImports(node.importClause.namedBindings) &&
            node.importClause.namedBindings.elements.some(
                (e) => e.name.text === "APP_LOCALE" && !e.propertyName,
            )
        ) {
            importsAppLocale = true;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const method = node.expression.name.text;
            if (DATE_METHODS.has(method)) check(node, node.arguments, method);
            else if (method === "toLocaleString" && !isNumericReceiver(node.expression.expression, sf))
                check(node, node.arguments, method);
        }
        if (
            (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
            isIntlDateTimeFormat(node.expression, sf)
        ) {
            check(node, node.arguments, "Intl.DateTimeFormat");
        }
        if (
            (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
            node.text === "en-US"
        ) {
            enUs.push(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return { findings, enUs, usesAppLocale, importsAppLocale };
}

const files = ROOTS.flatMap(sourceFiles);
const results = files.map((file) => ({
    file,
    ...scanSource(readFileSync(file, "utf8"), rel(file), CALL_ALLOWLIST[rel(file)]),
}));

describe("APP_LOCALE", () => {
    it("is en-IN and exported from the @pandian/client facade", () => {
        expect(APP_LOCALE).toBe("en-IN");
    });

    it("scans a meaningful number of source files", () => {
        // Guards against a broken root path silently scanning nothing.
        expect(files.length).toBeGreaterThan(100);
        expect(files.some((f) => rel(f) === "frontend/src/app/components/history/auditPresentation.ts")).toBe(true);
        expect(files.some((f) => rel(f).startsWith("packages/ui/src/"))).toBe(true);
        expect(files.some((f) => isTestFile(f))).toBe(false);
    });
});

describe("user-visible date formatting", () => {
    it("passes APP_LOCALE to every date toLocale*String and Intl.DateTimeFormat call", () => {
        const findings = results.flatMap((r) => r.findings);
        expect(
            findings.map((f) => `${f.file}:${f.line} ${f.reason}: ${f.call}`),
        ).toEqual([]);
    });

    it("imports APP_LOCALE from @pandian/client wherever it is used", () => {
        const local = results
            .filter((r) => r.usesAppLocale && !r.importsAppLocale)
            .map((r) => rel(r.file));
        expect(local).toEqual([]);
    });

    it('uses the literal "en-US" only at the allowlisted non-date places', () => {
        const unexpected = results
            .filter((r) => r.enUs.length > 0 && !(rel(r.file) in EN_US_ALLOWLIST))
            .map((r) => `${rel(r.file)}:${r.enUs.join(",")}`);
        expect(unexpected).toEqual([]);
    });

    it("keeps every allowlist entry live, so a stale exemption cannot hide a regression", () => {
        for (const [file, calls] of Object.entries(CALL_ALLOWLIST)) {
            const source = readFileSync(join(REPO, file), "utf8").replace(/\s+/g, " ");
            for (const call of calls) expect(source, `${file}: ${call}`).toContain(call);
        }
        for (const file of Object.keys(EN_US_ALLOWLIST)) {
            const hit = results.find((r) => rel(r.file) === file);
            expect(hit?.enUs.length ?? 0, file).toBeGreaterThan(0);
        }
    });
});

// The scanner itself: each rule must catch the regression it exists for.
describe("date-locale scanner", () => {
    const scanSnippet = (code: string) =>
        scanSource(code, "probe.tsx").findings.map((f) => f.call);

    it.each([
        ["no locale", "d.toLocaleDateString()"],
        ["undefined locale", "d.toLocaleDateString(undefined, { day: 'numeric' })"],
        ["literal en-US", "new Date(x).toLocaleString('en-US')"],
        ["literal en-IN instead of the constant", "d.toLocaleTimeString('en-IN')"],
        ["array locale", "d.toLocaleDateString([APP_LOCALE])"],
        ["locale-less Intl", "new Intl.DateTimeFormat().format(d)"],
        ["Intl with en-US", "new Intl.DateTimeFormat('en-US', {}).format(d)"],
        ["Intl called without new", "Intl.DateTimeFormat(undefined).format(d)"],
        ["date toLocaleString with no args", "time.toLocaleString()"],
    ])("flags %s", (_label, code) => {
        expect(scanSnippet(code)).toHaveLength(1);
    });

    it.each([
        ["APP_LOCALE date", "d.toLocaleDateString(APP_LOCALE, { day: 'numeric' })"],
        ["APP_LOCALE Intl", "new Intl.DateTimeFormat(APP_LOCALE, {}).format(d)"],
        ["a count", "value.length.toLocaleString()"],
        ["a constant count", "MAX_LENGTH.toLocaleString()"],
        ["a number format", "new Intl.NumberFormat('en-US').format(1)"],
    ])("accepts %s", (_label, code) => {
        expect(scanSnippet(code)).toEqual([]);
    });

    it("tells a shared APP_LOCALE import from a local or renamed one", () => {
        const use = "d.toLocaleDateString(APP_LOCALE);";
        const shared = scanSource(`import { APP_LOCALE } from "@pandian/client";\n${use}`, "a.ts");
        expect(shared).toMatchObject({ usesAppLocale: true, importsAppLocale: true });
        const local = scanSource(`const APP_LOCALE = "en-US";\n${use}`, "b.ts");
        expect(local).toMatchObject({ usesAppLocale: true, importsAppLocale: false });
        const renamed = scanSource(`import { X as APP_LOCALE } from "@pandian/client";\n${use}`, "c.ts");
        expect(renamed.importsAppLocale).toBe(false);
    });

    it("honours a call allowlist entry only for its exact text", () => {
        const allowed = ["Intl.DateTimeFormat()"];
        expect(scanSource("Intl.DateTimeFormat().resolvedOptions()", "d.ts", allowed).findings).toEqual([]);
        expect(scanSource("new Intl.DateTimeFormat().format(x)", "d.ts", allowed).findings).toHaveLength(1);
    });
});
