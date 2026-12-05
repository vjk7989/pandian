// Single-user local mode (ADR-7, ADR-15) has one local account and no web
// sign-in. The web app therefore offers no sign-out, password, MFA
// enrolment, email-change or delete-account controls, and no copy that tells
// the user to sign in, sign out or use a password. This test keeps it so:
//
//   1. No user-visible text in a production source of the web app or the
//      shared UI package (JSX text, a JSX attribute value, or a prose string
//      literal) names one of those controls.
//   2. The removed client auth functions are not exported any more, and no
//      production source imports or destructures them.
//   3. Nothing serves or links to the removed Security settings page.
//
// The MFA step-up popup stays (an organization that opts out of single-user
// mode can still require a code for a sensitive action), so its own file and
// the props a caller passes to it are allowlisted. Every other allowlist entry
// names the exact text and why it is never shown, and the reason is asserted.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as authApi from "@/app/lib/authApi";
import * as pandianApi from "@/app/lib/pandianApi";
import { userFacingApiError } from "@/app/lib/userFacingError";

const FRONTEND = resolve(__dirname, "../..");
const REPO = resolve(FRONTEND, "..");
const APP = join(FRONTEND, "src", "app");

const SCANNED_ROOTS = [join(FRONTEND, "src"), join(REPO, "packages", "ui", "src")];

const toPosix = (p: string) => p.split(sep).join("/");
const repoPath = (file: string) => toPosix(relative(REPO, file));

function isTestFile(file: string): boolean {
    const posix = toPosix(file);
    return (
        /\.(test|spec)\.[cm]?[jt]sx?$/.test(posix) ||
        posix.includes("/__tests__/") ||
        posix.includes("/__mocks__/") ||
        posix.includes("/test-utils/")
    );
}

function sourceFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...sourceFiles(full));
        else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
            if (!isTestFile(full)) out.push(full);
        }
    }
    return out;
}

/** Phrases a single-user web app must never show. */
const FORBIDDEN: ReadonlyArray<[label: string, pattern: RegExp]> = [
    ["Sign out", /\bsign[\s-]*out\b/i],
    ["Log out", /\blog[\s-]*out\b/i],
    ["Sign in", /\bsign[\s-]*in\b/i],
    ["Log in", /\blog[\s-]*in\b/i],
    ["Change password", /\bchange\s+(your\s+)?password\b/i],
    ["Set password", /\bset\s+(a\s+)?password\b/i],
    ["Delete account", /\bdelete\s+(your\s+)?account\b/i],
    ["authenticator", /authenticator/i],
];

/** The step-up popup: kept for organizations that opt out of single-user mode. */
const STEP_UP_POPUP_FILE = "frontend/src/app/components/popups/MfaVerificationPopup.tsx";
const STEP_UP_COMPONENT = "MfaVerificationPopup";

/**
 * Files whose copy is never shown in the web app, keyed by repo path. Each is
 * checked below: if a production source starts importing it, its copy becomes
 * reachable and this allowlist entry fails.
 */
const UNREACHABLE_FILES: Record<string, string> = {
    // The sign-in screens' error table. Every screen that used it was removed
    // with web sign-in; nothing in production imports it any more.
    "frontend/src/app/lib/authMessages.ts": "authMessages",
};

/**
 * Exact strings allowed in a given file. Each is a plain `Error` thrown when
 * there is no user; its callers show `userFacingApiError(error, fallback)`,
 * which returns the fallback for a plain Error (asserted below).
 */
const NEVER_SHOWN_STRINGS: Record<string, readonly string[]> = {};

/** A string literal is prose (shown to people) when it holds a space between words. */
const isProse = (text: string) => /[A-Za-z]\s+[A-Za-z]/.test(text);

function jsxTagName(node: ts.JsxOpeningLikeElement): string {
    return node.tagName.getText();
}

/** Inside an attribute of `<MfaVerificationPopup ...>`. */
function isStepUpPopupProp(node: ts.Node): boolean {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (ts.isJsxAttribute(p)) {
            const owner = p.parent?.parent;
            return !!owner && (ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner))
                && jsxTagName(owner) === STEP_UP_COMPONENT;
        }
        if (ts.isJsxElement(p) || ts.isSourceFile(p)) return false;
    }
    return false;
}

function inJsxAttribute(node: ts.Node): boolean {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (ts.isJsxAttribute(p)) return true;
        if (ts.isJsxElement(p) || ts.isSourceFile(p) || ts.isBlock(p)) return false;
    }
    return false;
}

type Hit = { file: string; line: number; phrase: string; text: string };

/** User-visible text in this source that names a forbidden control. */
function findForbiddenCopy(fileName: string, text: string): Hit[] {
    const file = repoPath(fileName);
    if (file === STEP_UP_POPUP_FILE || file in UNREACHABLE_FILES) return [];
    const allowedStrings = new Set(NEVER_SHOWN_STRINGS[file] ?? []);
    const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
    const hits: Hit[] = [];
    const check = (node: ts.Node, value: string) => {
        const normalised = value.replace(/\s+/g, " ").trim();
        if (!normalised || allowedStrings.has(normalised)) return;
        for (const [phrase, pattern] of FORBIDDEN) {
            if (pattern.test(normalised)) {
                const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                hits.push({ file, line: line + 1, phrase, text: normalised });
            }
        }
    };
    const visit = (node: ts.Node) => {
        if (ts.isJsxText(node)) {
            if (!isStepUpPopupProp(node)) check(node, node.text);
        } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            // Module specifiers and import paths are not copy.
            const parent = node.parent;
            const isSpecifier = parent && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent));
            if (!isSpecifier && !isStepUpPopupProp(node) && (inJsxAttribute(node) || isProse(node.text))) {
                check(node, node.text);
            }
        } else if (ts.isTemplateExpression(node)) {
            const joined = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" … ");
            if (!isStepUpPopupProp(node) && (inJsxAttribute(node) || isProse(joined))) check(node, joined);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return hits;
}

/** Functions removed with web sign-in, by the module that exported them. */
const REMOVED_EXPORTS: Record<string, readonly string[]> = {
    "@/app/lib/authApi": [
        "login",
        "signup",
        "startGoogleOAuth",
        "startSso",
        "exchangeAuthCode",
        "requestPasswordReset",
        "logout",
        "updateAuthEmail",
        "updateAuthPassword",
        "enrollMfa",
        "challengeMfa",
        "verifyMfa",
        "unenrollMfa",
    ],
    "@/app/lib/pandianApi": ["deleteAccount", "syncUserPasswordSet", "updateUserMfaOnLogin"],
};

/** Context members removed with web sign-in, by the hook that returned them. */
const REMOVED_CONTEXT_MEMBERS: Record<string, readonly string[]> = {
    useAuth: ["signOut", "updateEmail", "setPassword"],
    useUserProfile: ["syncPasswordSet", "updateMfaOnLogin"],
};

function moduleKey(specifier: string, fromFile: string): string | null {
    if (specifier in REMOVED_EXPORTS) return specifier;
    if (specifier.startsWith(".")) {
        const target = toPosix(resolve(fromFile, "..", specifier)).replace(/\.[jt]sx?$/, "");
        for (const key of Object.keys(REMOVED_EXPORTS)) {
            const abs = toPosix(join(FRONTEND, "src", key.slice(2)));
            if (target === abs) return key;
        }
    }
    return null;
}

/** Imports, re-exports and context destructurings of removed auth code. */
function findRemovedAuthUses(fileName: string, text: string): string[] {
    const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
    const hits: string[] = [];
    const record = (node: ts.Node, what: string) => {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`${repoPath(fileName)}:${line + 1} ${what}`);
    };
    const visit = (node: ts.Node) => {
        if (
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
        ) {
            const key = moduleKey(node.moduleSpecifier.text, fileName);
            if (key) {
                const removed = new Set(REMOVED_EXPORTS[key]);
                const names: ts.ModuleExportName[] = [];
                if (ts.isImportDeclaration(node)) {
                    const bindings = node.importClause?.namedBindings;
                    if (bindings && ts.isNamedImports(bindings)) {
                        for (const el of bindings.elements) names.push(el.propertyName ?? el.name);
                    }
                } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
                    for (const el of node.exportClause.elements) names.push(el.propertyName ?? el.name);
                }
                for (const n of names) if (removed.has(n.text)) record(n, `${n.text} from ${key}`);
            }
        }
        // const { signOut } = useAuth();
        if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
            const init = node.initializer;
            if (ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
                const members = REMOVED_CONTEXT_MEMBERS[init.expression.text];
                if (members) {
                    for (const el of node.name.elements) {
                        const prop = el.propertyName ?? el.name;
                        if (ts.isIdentifier(prop) && members.includes(prop.text)) {
                            record(el, `${prop.text} from ${init.expression.text}()`);
                        }
                    }
                }
            }
        }
        // useAuth().signOut
        if (
            ts.isPropertyAccessExpression(node) &&
            ts.isCallExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression)
        ) {
            const members = REMOVED_CONTEXT_MEMBERS[node.expression.expression.text];
            if (members?.includes(node.name.text)) {
                record(node, `${node.name.text} from ${node.expression.expression.text}()`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return hits;
}

/** Does this production source import the module at `target` (repo path, no extension)? */
function importsModule(fileName: string, text: string, alias: string, target: string): boolean {
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let found = false;
    const visit = (node: ts.Node) => {
        if (found) return;
        const spec =
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
                ? node.moduleSpecifier.text
                : ts.isCallExpression(node) &&
                    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
                    node.arguments[0] &&
                    ts.isStringLiteral(node.arguments[0])
                  ? node.arguments[0].text
                  : null;
        if (spec) {
            if (spec === alias) found = true;
            else if (spec.startsWith(".")) {
                const resolved = repoPath(resolve(fileName, "..", spec)).replace(/\.[jt]sx?$/, "");
                if (resolved === target) found = true;
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

const SECURITY_PAGE_REF = /(?<![\w./-])\/settings\/security(?=$|[/?#"'`\s])/;

function findSecurityPageReferences(fileName: string, text: string): string[] {
    const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
    const hits: string[] = [];
    const visit = (node: ts.Node) => {
        let value: string | null = null;
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) value = node.text;
        else if (ts.isTemplateExpression(node)) {
            value = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join("${…}");
        }
        if (value !== null && SECURITY_PAGE_REF.test(value)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            hits.push(`${repoPath(fileName)}:${line + 1} ${JSON.stringify(value)}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return hits;
}

const files = SCANNED_ROOTS.flatMap(sourceFiles);
const read = (f: string) => readFileSync(f, "utf8");

describe("the copy detector", () => {
    const scan = (code: string, name = "frontend/src/app/x.tsx") =>
        findForbiddenCopy(join(REPO, name), code).map((h) => h.phrase);

    it.each([
        ["JSX text", `const a = <button>Sign out</button>;`, "Sign out"],
        ["JSX text split over lines", "const a = <span>\n  Sign\n  out\n</span>;", "Sign out"],
        ["hyphenated", `const a = <p>Sign-in required</p>;`, "Sign in"],
        ["an aria-label", `const a = <button aria-label="Log out" />;`, "Log out"],
        ["a title", `const a = <div title="Log in again" />;`, "Log in"],
        ["a JSX expression attribute", `const a = <X label={"Change password"} />;`, "Change password"],
        ["a template attribute", "const a = <X label={`Set a password for ${n}`} />;", "Set password"],
        ["a prose literal", `const m = "Delete your account forever";`, "Delete account"],
        ["a lowercase prose literal", `const m = "use your authenticator app";`, "authenticator"],
        ["a .ts prose literal", `export const M = "Please sign in again.";`, "Sign in"],
    ])("flags %s", (_what, code, phrase) => {
        expect(scan(code)).toContain(phrase);
    });

    it.each([
        ["an operation label", `authRequest("auth.signin", "/x");`],
        ["an identifier-like literal", `const k = "sign-out-button";`],
        ["a comment", `// Sign out was removed\nconst a = 1;`],
        ["an icon import", `import { LogOut } from "lucide-react";`],
        ["the step-up popup's props", `const a = <MfaVerificationPopup message="Enter a code from your authenticator app." title="Sign in" />;`],
        ["an unrelated word", `const a = <p>Signing of the agreement is due.</p>;`],
        ["a login-free sentence", `const a = <p>Your session expired. Reload Pandian to continue.</p>;`],
        ["an empty string", `const a = "";`],
        ["an empty JSX element", `const a = <p></p>;`],
    ])("does not flag %s", (_what, code) => {
        expect(scan(code)).toEqual([]);
    });

    it("skips the step-up popup's own file and the unreachable table", () => {
        expect(scan(`const a = <p>Loading authenticator...</p>;`, STEP_UP_POPUP_FILE)).toEqual([]);
        expect(scan(`const a = "Log in again.";`, "frontend/src/app/lib/authMessages.ts")).toEqual([]);
    });

});

describe("the removed-auth-use detector", () => {
    const scan = (code: string, name = "frontend/src/app/x.tsx") => findRemovedAuthUses(join(REPO, name), code);

    it.each([
        [`import { logout } from "@/app/lib/authApi";`],
        [`import { logout as end } from "@/app/lib/authApi";`],
        [`import { deleteAccount } from "@/app/lib/pandianApi";`],
        [`export { enrollMfa } from "@/app/lib/authApi";`],
        [`import { login } from "./lib/authApi";`],
        [`const { user, signOut } = useAuth();`],
        [`const { setPassword: sp } = useAuth();`],
        [`const { updateMfaOnLogin } = useUserProfile();`],
        [`void useAuth().signOut();`],
    ])("flags %s", (code) => {
        expect(scan(code)).toHaveLength(1);
    });

    it.each([
        [`import { getAuthSession, challengeAndVerifyMfa } from "@/app/lib/authApi";`],
        [`import { login } from "@/app/lib/somethingElse";`],
        [`const { user } = useAuth();`],
        [`const { signOut } = useOtherThing();`],
        [`const logout = () => {};`],
    ])("does not flag %s", (code) => {
        expect(scan(code)).toEqual([]);
    });
});

describe("single-user web app: no account-security controls", () => {
    it("scans the web app and the shared UI package", () => {
        // Guard against a scan that silently finds nothing (moved roots).
        expect(files.length).toBeGreaterThan(100);
        expect(files.some((f) => toPosix(f).includes("/packages/ui/src/"))).toBe(true);
        expect(files.some((f) => repoPath(f) === STEP_UP_POPUP_FILE)).toBe(true);
    });

    it("no user-visible text names sign-in, sign-out, a password, the authenticator or account deletion", () => {
        const hits = files.flatMap((f) => findForbiddenCopy(f, read(f)));
        expect(hits.map((h) => `${h.file}:${h.line} [${h.phrase}] ${JSON.stringify(h.text)}`)).toEqual([]);
    });

    it.each(Object.entries(UNREACHABLE_FILES))(
        "%s is still unreachable from production code (else its copy needs review)",
        (file) => {
            const target = file.replace(/\.[jt]sx?$/, "");
            const alias = `@/${target.replace(/^frontend\/src\//, "")}`;
            const importers = files
                .filter((f) => repoPath(f) !== file)
                .filter((f) => importsModule(f, read(f), alias, target))
                .map(repoPath);
            expect(importers).toEqual([]);
        },
    );

    it.each(Object.entries(NEVER_SHOWN_STRINGS).flatMap(([file, texts]) => texts.map((t) => [file, t] as const)))(
        "%s: %j is still in the file and never reaches the screen",
        (file, text) => {
            // A stale allowlist entry would hide a new string with the same words.
            expect(read(join(REPO, file))).toContain(text);
            expect(userFacingApiError(new Error(text), "fallback")).toBe("fallback");
        },
    );
});

describe("single-user web app: removed client auth code", () => {
    it.each(REMOVED_EXPORTS["@/app/lib/authApi"])("authApi no longer exports %s", (name) => {
        expect(authApi).not.toHaveProperty(name);
    });

    it.each(REMOVED_EXPORTS["@/app/lib/pandianApi"])("pandianApi no longer exports %s", (name) => {
        expect(pandianApi).not.toHaveProperty(name);
    });

    it("keeps what the step-up popup and the session check still need", () => {
        for (const name of ["getAuthSession", "listMfaFactors", "getMfaAssurance", "challengeAndVerifyMfa", "clearLegacyBrowserAuthStorage"]) {
            expect(typeof (authApi as Record<string, unknown>)[name], name).toBe("function");
        }
    });

    it("no production source imports, re-exports or destructures removed auth code", () => {
        const hits = files.flatMap((f) => findRemovedAuthUses(f, read(f)));
        expect(hits).toEqual([]);
    });
});

describe("single-user web app: the Security settings page is gone", () => {
    it("no route folder serves /settings/security", () => {
        const dir = join(APP, "(pages)", "settings", "security");
        expect(existsSync(dir) && readdirSync(dir).length > 0, dir).toBe(false);
        // Nor in another route group.
        const groups = readdirSync(APP, { withFileTypes: true })
            .filter((e) => e.isDirectory() && /^\(.*\)$/.test(e.name))
            .map((e) => join(APP, e.name, "settings", "security"));
        for (const g of groups) expect(existsSync(g), g).toBe(false);
        expect(existsSync(join(APP, "settings", "security"))).toBe(false);
    });

    it("no production source links to /settings/security", () => {
        const hits = files.flatMap((f) => findSecurityPageReferences(f, read(f)));
        expect(hits).toEqual([]);
    });

    it.each([
        [`router.push("/settings/security")`, 1],
        [`<a href="/settings/security#password">x</a>`, 1],
        ["const u = `/settings/security/${tab}`;", 1],
        [`router.push("/settings/security-keys")`, 0],
        [`router.push("/settings/securityx")`, 0],
        [`router.push("/api/settings/security")`, 0],
    ])("the link detector on %s finds %i", (code, count) => {
        expect(findSecurityPageReferences(join(FRONTEND, "src", "x.tsx"), code)).toHaveLength(count);
    });
});
