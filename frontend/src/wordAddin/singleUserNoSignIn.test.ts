// Single-user local mode: the Word add-in has no sign-in or sign-out. No user
// visible text in its production sources may name either, and the removed
// sign-in modules must stay gone.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SESSION_EXPIRED_MESSAGE } from "../../../word-addin/src/taskpane/lib/sessionRefresh";

const ADDIN_SRC = resolve(__dirname, "../../../word-addin/src");
const SIGN_IN_OR_OUT = /\b(sign|log)(ged|ning)?[\s-]*(in|out)\b|\blogin\b|\bsigned\b|\blogged\b|password/i;

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return sources(full);
        return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [full] : [];
    });
}

function visibleText(file: string): string[] {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
            const text = node.text.trim();
            if (text && SIGN_IN_OR_OUT.test(text)) found.push(text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
}

describe("Word add-in without sign-in", () => {
    it("shows no sign-in, sign-out or password text", () => {
        const hits = sources(ADDIN_SRC).flatMap((file) =>
            visibleText(file).map((text) => `${relative(ADDIN_SRC, file).split(sep).join("/")}: ${text}`),
        );
        expect(hits).toEqual([]);
    });

    it("no longer ships the sign-in screen, the OAuth dialog or their protocol", () => {
        for (const path of ["taskpane/auth/LoginPage.tsx", "taskpane/auth/oauthProtocol.ts", "oauth-dialog"]) {
            expect(existsSync(join(ADDIN_SRC, path)), path).toBe(false);
        }
    });

    it("words an unavailable session as a reload, never as a sign-in", () => {
        expect(SESSION_EXPIRED_MESSAGE).toBe("Reload Pandian to continue.");
    });
});
