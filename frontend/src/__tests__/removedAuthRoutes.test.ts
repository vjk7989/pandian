// Single-user local mode (ADR-7) has no sign-in pages. Their routes are gone
// and `next.config.ts` redirects each of them to "/". This test keeps them
// gone: nothing under `frontend/src/app` may define one of those routes again
// (in any route group), and no production source in the web app or the shared
// packages may name one as a navigation target, in a string literal, a
// template literal, or a `startsWith`/equality check against a pathname.
//
// `next.config.ts` is the one place that is meant to name these paths (the
// redirects); it lives outside the scanned trees, so it needs no allowlist
// entry. API endpoints under `/api/auth/*` that share a last segment with a
// removed page (`authRequest("auth.signin", "/login", ...)`) are request
// paths, not navigation targets; they are allowlisted below by callee.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FRONTEND = resolve(__dirname, "../..");
const REPO = resolve(FRONTEND, "..");
const APP = join(FRONTEND, "src", "app");

const REMOVED_ROUTES = [
    "/login",
    "/signup",
    "/setup",
    "/forgot-password",
    "/reset-password",
    "/verify-mfa",
    "/auth/callback",
];

const SCANNED_ROOTS = [
    join(FRONTEND, "src"),
    join(REPO, "packages", "ui", "src"),
    join(REPO, "packages", "client", "src"),
];

/**
 * Calls whose string arguments are backend request paths, not pages.
 * `authRequest` prefixes `/api/auth`, so "/login" there is POST
 * /api/auth/login, the sign-in endpoint the Word add-in still uses.
 */
const REQUEST_PATH_CALLEES = new Set(["authRequest"]);

const toPosix = (p: string) => p.split(sep).join("/");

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

const ROUTE_ALTERNATION = REMOVED_ROUTES.map((r) =>
    r.slice(1).replace(/[-/]/g, (c) => `\\${c}`),
).join("|");

/** A literal that *is* a removed route (or a sub-path / query of one). */
const WHOLE_LITERAL = new RegExp(`^\\/(?:${ROUTE_ALTERNATION})(?=$|[/?#])`);
/**
 * A removed route anywhere in a literal, as its own path segment: catches
 * `${origin}/login?next=...` and "https://app/signup". The lookbehind keeps
 * `/api/auth/login` and `/settings/setup-x` out.
 */
const EMBEDDED = new RegExp(`(?<![\\w./-])\\/(?:${ROUTE_ALTERNATION})(?=$|[/?#"'\`\\s])`);

function calleeName(call: ts.CallExpression): string | null {
    const e = call.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return null;
}

function isRequestPathArgument(node: ts.Node): boolean {
    const parent = node.parent;
    if (!parent || !ts.isCallExpression(parent)) return false;
    const name = calleeName(parent);
    return name !== null && REQUEST_PATH_CALLEES.has(name) && parent.arguments.includes(node as ts.Expression);
}

function findRemovedRouteReferences(fileName: string, text: string): string[] {
    const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
    const hits: string[] = [];
    const record = (node: ts.Node, value: string) => {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`${toPosix(relative(REPO, fileName))}:${line + 1} ${JSON.stringify(value)}`);
    };
    const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            if ((WHOLE_LITERAL.test(node.text) || EMBEDDED.test(node.text)) && !isRequestPathArgument(node)) {
                record(node, node.text);
            }
        } else if (ts.isTemplateExpression(node)) {
            const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
            if (parts.some((p) => WHOLE_LITERAL.test(p) || EMBEDDED.test(p)) && !isRequestPathArgument(node)) {
                record(node, parts.join("${…}"));
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return hits;
}

/** The URL path a folder under src/app serves, ignoring (groups) and @slots. */
function routeOf(dir: string): string {
    const segments = toPosix(relative(APP, dir))
        .split("/")
        .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@") && !s.startsWith("_"));
    return `/${segments.join("/")}`;
}

function routeDirs(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = join(dir, entry.name);
        out.push(full, ...routeDirs(full));
    }
    return out;
}

const isRemovedRoute = (path: string) =>
    REMOVED_ROUTES.some((r) => path === r || path.startsWith(`${r}/`));

describe("the detector", () => {
    // The scan is only as good as its matcher; pin both sides of it.
    const scan = (code: string, name = "x.tsx") => findRemovedRouteReferences(join(FRONTEND, "src", name), code);

    it.each([
        [`router.push("/login")`],
        [`router.replace('/signup/check-email')`],
        [`redirect("/setup")`],
        ["const h = `/login?next=${encodeURIComponent(p)}`;"],
        ["window.location.assign(`${origin}/reset-password`)"],
        [`<a href="/forgot-password">x</a>`],
        [`<Link href="/verify-mfa?x=1">x</Link>`],
        [`if (pathname.startsWith("/auth/callback")) {}`],
        [`const r = ["/login", "/sso"];`],
        [`const u = "/login#top";`],
    ])("flags %s", (code) => {
        expect(scan(code)).toHaveLength(1);
    });

    it.each([
        [`fetch("/api/auth/login")`],
        [`authRequest("auth.signin", "/login", {})`],
        [`router.push("/settings")`],
        [`router.push("/setup-wizard")`],
        [`router.push("/settings/setup")`],
        [`router.push("/loginx")`],
        [`router.push("/signups")`],
        [`router.push("/auth")`],
        [`router.push("/auth/callbacks")`],
        [`const label = "login verification";`],
        [`const s = "Start again from the login page.";`],
        [`// router.push("/login")`],
        [`const e = "";`],
    ])("does not flag %s", (code) => {
        expect(scan(code)).toEqual([]);
    });
});

describe("removed sign-in routes", () => {
    it("no route folder under src/app serves a removed sign-in path, in any route group", () => {
        const offending = routeDirs(APP)
            .filter((dir) => readdirSync(dir).some((f) => /^(page|route|layout)\.[jt]sx?$/.test(f)))
            .map(routeOf)
            .filter(isRemovedRoute);
        expect(offending).toEqual([]);
    });

    it.each(REMOVED_ROUTES)("the %s folder is gone from src/app", (route) => {
        const dir = join(APP, ...route.slice(1).split("/"));
        expect(existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).length > 0, dir).toBe(false);
    });

    it("no production source in the web app or the shared packages navigates to a removed route", () => {
        const files = SCANNED_ROOTS.flatMap(sourceFiles);
        // Guard against a scan that silently finds nothing (moved roots).
        expect(files.length).toBeGreaterThan(100);
        expect(files.some((f) => toPosix(f).includes("/packages/ui/src/"))).toBe(true);
        const hits = files.flatMap((f) => findRemovedRouteReferences(f, readFileSync(f, "utf8")));
        expect(hits).toEqual([]);
    });
});
