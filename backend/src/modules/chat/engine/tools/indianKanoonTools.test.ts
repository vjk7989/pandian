import { describe, expect, it } from "vitest";
import {
    INDIANKANOON_COURT_FILTERS,
    INDIANKANOON_SYSTEM_PROMPT,
    INDIANKANOON_TOOLS,
    INDIANKANOON_TOOL_NAMES,
} from "./indianKanoonTools";

const schemaText = JSON.stringify(INDIANKANOON_TOOLS);
const toolByName = (name: string) =>
    INDIANKANOON_TOOLS.find((t) => t.function.name === name);

describe("Indian Kanoon tool schemas", () => {
    it("advertises all five tools, search included", () => {
        expect(INDIANKANOON_TOOLS.map((t) => t.function.name).sort()).toEqual(
            Object.values(INDIANKANOON_TOOL_NAMES).sort(),
        );
    });

    it("limits the court filter to the doctypes list", () => {
        const search = toolByName(INDIANKANOON_TOOL_NAMES.searchCaseLaw);
        const court = (
            search?.function.parameters.properties as unknown as Record<string, { enum?: string[] }>
        ).court;
        expect(court.enum).toEqual([...INDIANKANOON_COURT_FILTERS]);
        expect(INDIANKANOON_COURT_FILTERS).toContain("supremecourt");
        expect(INDIANKANOON_COURT_FILTERS).toContain("kolkata");
        expect(INDIANKANOON_COURT_FILTERS).toContain("tribunals");
    });

    it("describes the date filters as DD/MM/YYYY", () => {
        expect(schemaText).toMatch(/filedAfter[^}]*DD\/MM\/YYYY/);
        expect(schemaText).toMatch(/filedBefore[^}]*DD\/MM\/YYYY/);
    });

    it.each(["U.S.", "F.3d", "S. Ct.", "Bluebook", "federal", "Federal", "opinion cluster"])(
        "has no US wording %j in any schema or the research prompt",
        (needle) => {
            expect(schemaText).not.toContain(needle);
            expect(INDIANKANOON_SYSTEM_PROMPT).not.toContain(needle);
        },
    );

    it("gives Indian citation examples", () => {
        for (const example of ["(2017) 10 SCC 1", "AIR 1973 SC 1461", "2023 INSC 123"]) {
            expect(schemaText).toContain(example);
            expect(INDIANKANOON_SYSTEM_PROMPT).toContain(example);
        }
    });
});

describe("Indian Kanoon research prompt", () => {
    it.each([
        "Supreme Court",
        "bench strength",
        "Read the judgment before relying on it",
        "Verify every citation",
        "web_match",
        "less authoritative",
        "never invent",
        "ambiguous",
        "not_found",
    ])("covers %j", (phrase) => {
        expect(INDIANKANOON_SYSTEM_PROMPT).toContain(phrase);
    });
});
