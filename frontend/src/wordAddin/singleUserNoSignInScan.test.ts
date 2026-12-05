// Single-user local mode (A5), edge cases for the add-in's no-sign-in scan.
// singleUserNoSignIn.test.ts matches `sign in`/`log out`/`password`; this
// widens the net to inflected forms ("signed back in", "logged out"),
// one-word forms (login, signout), OAuth/Google sign-in, template-literal
// text and the HTML entry pages, and checks webpack and the shared 401 copy
// by source. Nothing is allowlisted.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "../../..");
const ADDIN = join(REPO, "word-addin");
const ADDIN_SRC = join(ADDIN, "src");

// "sign in", "signed back in", "Sign-out", "logging in", "login", "signout",
// "password", "OAuth", "Continue with Google".
const SIGN_IN_TEXT =
    /\b(sign|log)(g?ed|g?ing|s)?[\s-]*(back[\s-]*)?(in|out|on|off)\b|\b(login|logout|signin|signout|signup)\b|password|\boauth\b|with google/i;

function walk(dir: string, accept: (name: string) => boolean): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return walk(full, accept);
        return accept(entry.name) ? [full] : [];
    });
}

const isProductionSource = (name: string) => /\.tsx?$/.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith(".d.ts");

function rel(file: string): string {
    return relative(REPO, file).split(sep).join("/");
}

/** Every piece of literal text the source could put on screen. */
function literalText(file: string): string[] {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if (
            ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddle(node) ||
            ts.isTemplateTail(node) ||
            ts.isJsxText(node)
        ) {
            const text = node.text.trim();
            if (text) found.push(text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

describe("the scan itself", () => {
    it("catches the forms the narrower scan misses", () => {
        for (const text of [
            "You're signed back in",
            "Signed out",
            "Logging in…",
            "Login",
            "Sign-out",
            "Continue with Google",
            "OAuth sign-in failed",
            "Reset password",
        ]) {
            expect(text, text).toMatch(SIGN_IN_TEXT);
        }
    });

    it("leaves ordinary words alone", () => {
        for (const text of [
            "Couldn't reach Pandian",
            "Reload Pandian to continue.",
            "Session unavailable",
            "Design in progress",
            "signal",
            "catalog in use",
            "Logo",
        ]) {
            expect(text, text).not.toMatch(SIGN_IN_TEXT);
        }
    });

    it("reads template-literal text, JSX text and attribute strings", () => {
        const file = join(REPO, "frontend", "src", "wordAddin", "__scan_fixture__.tsx");
        const sf = ts.createSourceFile(
            file,
            "const a = `Hello ${name}, you're signed back in`; const b = <button aria-label=\"Log out\" title='Sign out'>Login</button>;",
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX,
        );
        const texts: string[] = [];
        const visit = (node: ts.Node) => {
            if (ts.isStringLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
                texts.push(node.text.trim());
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
        expect(texts.filter((t) => SIGN_IN_TEXT.test(t))).toEqual([
            ", you're signed back in",
            "Log out",
            "Sign out",
            "Login",
        ]);
    });
});

describe("Word add-in sources say nothing about signing in", () => {
    it("no string literal, template text, JSX text, aria-label or title names sign-in, sign-out, OAuth or a password", () => {
        const hits = walk(ADDIN_SRC, isProductionSource).flatMap((file) =>
            literalText(file)
                .filter((text) => SIGN_IN_TEXT.test(text))
                .map((text) => `${rel(file)}: ${text}`),
        );
        expect(hits).toEqual([]);
    });

    it("the HTML entry pages carry no sign-in text either", () => {
        const pages = walk(ADDIN_SRC, (name) => name.endsWith(".html"));
        expect(pages.length).toBeGreaterThan(0);
        const hits = pages.flatMap((file) => {
            const visible = readFileSync(file, "utf8")
                .replace(/<!--[\s\S]*?-->/g, "")
                .replace(/<script[\s\S]*?<\/script>/gi, "");
            return SIGN_IN_TEXT.test(visible) ? [rel(file)] : [];
        });
        expect(hits).toEqual([]);
    });

    it("no production module imports a removed sign-in module", () => {
        const removed = /(LoginPage|oauthProtocol|oauth-dialog)/;
        const hits = walk(ADDIN_SRC, isProductionSource).flatMap((file) => {
            const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            return sf.statements
                .filter((s): s is ts.ImportDeclaration | ts.ExportDeclaration =>
                    ts.isImportDeclaration(s) || ts.isExportDeclaration(s))
                .map((s) => (s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : ""))
                .filter((spec) => removed.test(spec))
                .map((spec) => `${rel(file)}: ${spec}`);
        });
        expect(hits).toEqual([]);
    });

    it("the session store exports no sign-in, sign-out or OAuth hand-off", async () => {
        const session = await import("../../../word-addin/src/taskpane/auth/session");
        const names = Object.keys(session);
        expect(names.filter((n) => /sign|log(in|out)|google|handoff|oauth|password/i.test(n))).toEqual([]);
    });

    it("the deleted sign-out icon is not referenced", () => {
        expect(existsSync(join(REPO, "frontend", "public", "icons", "sign-out.svg"))).toBe(false);
        const hits = [
            ...walk(ADDIN_SRC, isProductionSource),
            ...walk(join(REPO, "packages", "ui", "src"), isProductionSource),
        ].filter((file) => readFileSync(file, "utf8").includes("sign-out.svg"));
        expect(hits.map(rel)).toEqual([]);
    });
});

describe("webpack.config.js", () => {
    const config = readFileSync(join(ADDIN, "webpack.config.js"), "utf8");

    it("has no oauth-dialog entry, chunk or HTML page", () => {
        expect(config).not.toMatch(/oauth/i);
        expect(config).not.toMatch(/LoginPage/);
    });

    it("builds exactly the task pane and the ribbon commands", () => {
        const entry = /entry:\s*\{([\s\S]*?)\}/.exec(config)?.[1] ?? "";
        const names = [...entry.matchAll(/^\s*([\w-]+)\s*:/gm)].map((m) => m[1]);
        expect(names.sort()).toEqual(["commands", "taskpane"]);
        const chunks = [...config.matchAll(/chunks:\s*\[([^\]]*)\]/g)].flatMap((m) =>
            m[1].split(",").map((c) => c.trim().replace(/["']/g, "")).filter(Boolean),
        );
        expect(chunks.sort()).toEqual(["commands", "taskpane"]);
    });

    it("every ./src path it names exists", () => {
        const paths = [...config.matchAll(/["'](\.\/src\/[^"']+)["']/g)].map((m) => m[1]);
        expect(paths.length).toBeGreaterThan(0);
        for (const p of paths) expect(existsSync(join(ADDIN, p)), p).toBe(true);
    });
});

describe("the 401 copy has one source", () => {
    it("the web app no longer overrides the shared unauthenticated copy", () => {
        const web = readFileSync(join(REPO, "frontend", "src", "app", "lib", "userFacingError.ts"), "utf8");
        expect(web).not.toMatch(/SESSION_UNAVAILABLE/);
        expect(web).not.toMatch(/["']unauthenticated["']/);
        expect(web).not.toMatch(/Reload Pandian to continue/);
        expect(web).not.toMatch(/Session unavailable/);
    });

    it("packages/client holds the copy, worded without sign-in", () => {
        const shared = readFileSync(join(REPO, "packages", "client", "src", "userError.ts"), "utf8");
        expect(shared).toMatch(/unauthenticated:\s*"Session unavailable"/);
        expect(shared).toMatch(/unauthenticated:\s*"Reload Pandian to continue\."/);
        expect(shared).not.toMatch(/Sign in required|Sign in again/);
    });

    it("the add-in does not restate the shared 401 sentences as its own literals", () => {
        // AC3: packages/client is the single source. A second literal drifts
        // the moment the shared copy changes.
        const hits = walk(ADDIN_SRC, isProductionSource).flatMap((file) =>
            literalText(file)
                .filter((text) => text === "Reload Pandian to continue." || text === "Session unavailable")
                .map((text) => `${rel(file)}: ${text}`),
        );
        expect(hits).toEqual([]);
    });
});
