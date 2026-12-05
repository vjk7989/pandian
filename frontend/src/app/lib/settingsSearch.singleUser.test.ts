import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS_SEARCH_ENTRIES, searchSettings } from "./settingsSearch";

// Single-user local mode: Settings search offers nothing for the removed
// Security page (password, MFA) or the removed Danger Zone (delete account),
// and no entry describes signing in.

const PAGES = resolve(__dirname, "..", "(pages)");

const REMOVED_TEXT = /\b(security|password|passcode|mfa|2fa|two[\s-]?factor|multi[\s-]?factor|authenticator|totp|sign[\s-]*(in|out)|log[\s-]*(in|out)|login|danger zone|delete (your )?account|change email|update email)\b/i;

describe("Settings search in single-user mode", () => {
    it("has entries (the guard against an empty table)", () => {
        expect(SETTINGS_SEARCH_ENTRIES.length).toBeGreaterThan(5);
    });

    it("has no Security tab, Password, MFA or Delete-account entry", () => {
        for (const entry of SETTINGS_SEARCH_ENTRIES) {
            expect(entry.tabId, entry.id).not.toBe("security");
            expect(entry.tab, entry.id).not.toMatch(/security/i);
            expect(entry.href, entry.id).not.toMatch(/^\/settings\/security(?=$|[/?#])/);
            expect(entry.href, entry.id).not.toContain("#danger-zone");
            expect(entry.id, entry.id).not.toMatch(/^(security-|account-delete$)/);
        }
    });

    it("no entry's words mention a removed control or signing in", () => {
        const offending = SETTINGS_SEARCH_ENTRIES.filter((entry) =>
            [entry.title, entry.tab, entry.description, ...entry.keywords].some((text) => REMOVED_TEXT.test(text)),
        ).map((entry) => entry.id);
        expect(offending).toEqual([]);
    });

    it.each([
        "security",
        "password",
        "change password",
        "reset password",
        "2fa",
        "mfa",
        "two factor",
        "authenticator",
        "sign out",
        "log out",
        "sign in",
        "delete account",
        "danger zone",
        "change email",
    ])("%j leads to no removed page or control", (query) => {
        for (const result of searchSettings(query)) {
            const { entry } = result;
            expect(entry.href, `${query} -> ${entry.id}`).not.toMatch(/^\/settings\/security|#danger-zone/);
            expect(entry.title, `${query} -> ${entry.id}`).not.toMatch(/password|multi-factor|delete account/i);
        }
    });

    it("still finds the read-only Email entry on the Account page", () => {
        const results = searchSettings("email");
        const hrefs = results.map((r) => r.entry.href);
        expect(hrefs).toContain("/settings/account#email");
        const email = SETTINGS_SEARCH_ENTRIES.find((e) => e.href === "/settings/account#email");
        expect(email?.title).toBe("Email");
    });

    it.each(["", "   ", "the", "?"])("an empty or stop-word query %j gives nothing", (query) => {
        expect(searchSettings(query)).toEqual([]);
    });

    it("every entry points at a Settings page that exists", () => {
        const missing = [...new Set(SETTINGS_SEARCH_ENTRIES.map((e) => e.href.split(/[?#]/)[0]))].filter(
            (path) => !["page.tsx", "page.ts"].some((f) => existsSync(join(PAGES, ...path.slice(1).split("/"), f))),
        );
        expect(missing).toEqual([]);
    });
});
