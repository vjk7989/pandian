import { describe, expect, it } from "vitest";
import { organizationSettingsSearchEntries } from "./organizationSettingsSearch";
import {
    SETTINGS_SEARCH_ENTRIES,
    searchSettings,
    type SettingsSearchResult,
} from "./settingsSearch";

// The settings index names a client engagement a "matter": the shown
// description says so, and the word people now type finds the entry.

function ids(results: SettingsSearchResult[]) {
    return results.map((result) => result.entry.id);
}

const ORG_ENTRIES = organizationSettingsSearchEntries("org-1");
const WORD = /\bprojects?\b/i;

describe("settings search, matters", () => {
    it("finds bulk deletion from the word matters", () => {
        for (const query of ["matters", "Matters", "matter", "delete matters", "delete my matters"]) {
            expect(ids(searchSettings(query)), query).toContain("privacy-delete");
        }
    });

    it("counts the whole keyword phrase as an exact hit", () => {
        const hit = searchSettings("delete matters").find(
            (result) => result.entry.id === "privacy-delete",
        );
        expect(hit?.kind).toBe("exact");
    });

    it("forgives a typo in matters", () => {
        expect(ids(searchSettings("delete mattres"))).toContain("privacy-delete");
    });

    it("finds an organization's bulk deletion from matters", () => {
        expect(ids(searchSettings("matters", ORG_ENTRIES))).toContain("org-privacy-delete");
    });

    it("says matter, not project, in every shown title, tab and description", () => {
        const shown = [...SETTINGS_SEARCH_ENTRIES, ...ORG_ENTRIES].flatMap((entry) =>
            [entry.title, entry.tab, entry.description]
                .filter((text) => WORD.test(text))
                .map((text) => `${entry.id}: ${text}`),
        );
        expect(shown).toEqual([]);
    });

    it("keeps the deep links the rename must not move", () => {
        const personal = SETTINGS_SEARCH_ENTRIES.find((entry) => entry.id === "privacy-delete");
        const org = ORG_ENTRIES.find((entry) => entry.id === "org-privacy-delete");
        expect(personal?.href).toBe("/settings/privacy-data#delete-data");
        expect(org?.href).toBe("/organizations/org-1/settings/privacy-data#org-privacy-delete");
    });

    it("gives nothing for an empty query, matters or not", () => {
        expect(searchSettings("")).toEqual([]);
        expect(searchSettings("   ", ORG_ENTRIES)).toEqual([]);
    });
});
