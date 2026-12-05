import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
    INDIANKANOON_COURT_FILTERS,
    INDIANKANOON_SYSTEM_PROMPT,
    INDIANKANOON_TOOLS,
    INDIANKANOON_TOOL_NAMES,
} from "./indianKanoonTools";
import {
    PLAYBOOK_TOOLS,
    PROJECT_EXTRA_TOOLS,
    TABULAR_TOOLS,
    TOOLS,
    WORKFLOW_TOOLS,
} from "./toolSchemas";
import { WORD_CLIENT_TOOLS } from "./wordClientTools";
import { ASK_PARENT_TOOL, delegateSystemPrompt, delegateTool } from "./delegateTools";
import {
    PANDIAN_WEB_SEARCH_SYSTEM_PROMPT,
    PROVIDER_WEB_READ_SYSTEM_PROMPT,
    WEB_SEARCH_SYSTEM_PROMPT,
    webToolsFor,
} from "./webSearchTools";
import type { WebSearchPlan } from "../../../../lib/webSearch/plan";
import {
    EARLIER_TURNS_PROMPT,
    INDIAN_LEGAL_CONTEXT,
    buildSystemPrompt,
} from "../prompts";
import { buildWordChatSystemPrompt } from "../wordPrompt";

// Edge cases for C2: the case-law tools are Indian end to end, and every
// tool the prompt names is both advertised and routed.

type Schema = {
    function: {
        name: string;
        description?: string;
        parameters: { properties: Record<string, { enum?: string[]; description?: string }> };
    };
};

const ikNames = new Set<string>(Object.values(INDIANKANOON_TOOL_NAMES));
const keyByName = new Map<string, string>(
    Object.entries(INDIANKANOON_TOOL_NAMES).map(([key, name]) => [name, key]),
);
const schemaNames = (INDIANKANOON_TOOLS as unknown as Schema[]).map((t) => t.function.name);
const searchSchema = (INDIANKANOON_TOOLS as unknown as Schema[]).find(
    (t) => t.function.name === INDIANKANOON_TOOL_NAMES.searchCaseLaw,
)!;

/** Names the dispatcher routes, read from its source rather than restated. */
function dispatcherRoutedNames(): string[] {
    const source = readFileSync(resolve(__dirname, "toolDispatcher.ts"), "utf8");
    const byKey = [
        ...source.matchAll(/tc\.function\.name\s*===\s*INDIANKANOON_TOOL_NAMES\.(\w+)/g),
    ].map((m) => (INDIANKANOON_TOOL_NAMES as Record<string, string>)[m[1]] ?? `<unknown key ${m[1]}>`);
    const byLiteral = [
        ...source.matchAll(/tc\.function\.name\s*===\s*["'](indiankanoon_[a-z_]+)["']/g),
    ].map((m) => m[1]);
    return [...new Set([...byKey, ...byLiteral])];
}

describe("schema / dispatcher / prompt name parity (derived from source)", () => {
    const routed = dispatcherRoutedNames();
    const prompted = [
        ...new Set(INDIANKANOON_SYSTEM_PROMPT.match(/indiankanoon_[a-z_]+/g) ?? []),
    ];

    it("finds the dispatcher branches at all (guards the source scan)", () => {
        expect(routed.length).toBeGreaterThan(0);
    });

    it("routes every schema'd Indian Kanoon tool (no orphan schema)", () => {
        for (const name of schemaNames) expect(routed).toContain(name);
    });

    it("has a schema for every routed Indian Kanoon tool (no orphan branch)", () => {
        for (const name of routed) expect(schemaNames).toContain(name);
    });

    it("advertises every tool the research prompt names, search included", () => {
        expect(prompted).toContain(INDIANKANOON_TOOL_NAMES.searchCaseLaw);
        for (const name of prompted) expect(schemaNames).toContain(name);
        for (const name of prompted) expect(routed).toContain(name);
    });

    it("names all five tools in the prompt", () => {
        expect(prompted.sort()).toEqual([...ikNames].sort());
    });

    it("has no duplicate tool names in the schemas", () => {
        expect(new Set(schemaNames).size).toBe(schemaNames.length);
        for (const name of schemaNames) expect(keyByName.has(name)).toBe(true);
    });

    it("does not reuse an Indian Kanoon name in any other tool list", () => {
        const others = [
            ...TOOLS,
            ...PROJECT_EXTRA_TOOLS,
            ...TABULAR_TOOLS,
            ...WORKFLOW_TOOLS,
            ...PLAYBOOK_TOOLS,
            ...WORD_CLIENT_TOOLS,
        ] as unknown as Schema[];
        for (const tool of others) expect(ikNames.has(tool.function.name)).toBe(false);
    });
});

describe("court filter enum", () => {
    const court = searchSchema.function.parameters.properties.court;

    it("is a closed enum of lower-case doctypes tokens", () => {
        expect(court.enum).toBeDefined();
        expect(court.enum!.length).toBeGreaterThan(0);
        for (const value of court.enum!) expect(value).toMatch(/^[a-z]+$/);
        expect(new Set(court.enum).size).toBe(court.enum!.length);
    });

    it.each(["us-supreme", "scotus", "Delhi", "SUPREMECOURT", "federal", "", "delhi "])(
        "does not admit %j (enum match is exact and case-sensitive)",
        (value) => {
            expect(court.enum).not.toContain(value);
        },
    );

    it("names the courts whose doctypes differ from their common name", () => {
        expect(court.description).toMatch(/kolkata[^.;]*Calcutta/);
        expect(court.description).toMatch(/chennai[^.;]*Madras/);
    });

    it("is the only enum property on the search tool, and required is just query", () => {
        const props = searchSchema.function.parameters.properties;
        const enums = Object.entries(props).filter(([, p]) => p.enum);
        expect(enums.map(([k]) => k)).toEqual(["court"]);
        expect(
            (searchSchema.function.parameters as unknown as { required: string[] }).required,
        ).toEqual(["query"]);
    });

    it("keeps INDIANKANOON_COURT_FILTERS and the schema enum identical", () => {
        expect(court.enum).toEqual([...INDIANKANOON_COURT_FILTERS]);
    });
});

describe("date filters", () => {
    it.each(["filedAfter", "filedBefore"])("%s is a DD/MM/YYYY string, not a US date", (key) => {
        const prop = searchSchema.function.parameters.properties[key] as {
            type?: string;
            description?: string;
        };
        expect(prop.type).toBe("string");
        expect(prop.description).toContain("DD/MM/YYYY");
        expect(prop.description).not.toMatch(/MM\/DD|YYYY-MM-DD/);
    });

    it("the prompt describes date filters as DD/MM/YYYY", () => {
        expect(INDIANKANOON_SYSTEM_PROMPT).toContain("DD/MM/YYYY");
        expect(INDIANKANOON_SYSTEM_PROMPT).not.toMatch(/MM\/DD\/YYYY/);
    });
});

// ---------------------------------------------------------------------------
// US legal wording: every tool schema and every prompt variant.
// ---------------------------------------------------------------------------

const US_TERMS: (string | RegExp)[] = [
    "U.S.",
    "F.3d",
    "F.2d",
    "F. Supp",
    "S. Ct.",
    /bluebook/i,
    /federal court/i,
    /circuit court/i,
    /opinion cluster/i,
    // Built at runtime so this file does not itself carry the name.
    new RegExp(["Court", "Listener"].join(""), "i"),
    /courtlistener\.com/i,
];

const allToolSchemas: [string, unknown][] = [
    ["TOOLS", TOOLS],
    ["PROJECT_EXTRA_TOOLS", PROJECT_EXTRA_TOOLS],
    ["TABULAR_TOOLS", TABULAR_TOOLS],
    ["WORKFLOW_TOOLS", WORKFLOW_TOOLS],
    ["PLAYBOOK_TOOLS", PLAYBOOK_TOOLS],
    ["INDIANKANOON_TOOLS", INDIANKANOON_TOOLS],
    ["WORD_CLIENT_TOOLS", WORD_CLIENT_TOOLS],
    ["ASK_PARENT_TOOL", ASK_PARENT_TOOL],
    ["delegateTool", delegateTool("model-a", ["model-a", "model-b"])],
    ["webToolsFor(provider)", webToolsFor("provider")],
    ["webToolsFor(service)", webToolsFor("firecrawl" as WebSearchPlan)],
];

const allPrompts: [string, string][] = [
    ["buildSystemPrompt(true)", buildSystemPrompt(true)],
    ["buildSystemPrompt(false)", buildSystemPrompt(false)],
    ["buildSystemPrompt()", buildSystemPrompt()],
    ["buildWordChatSystemPrompt(true)", buildWordChatSystemPrompt(true)],
    ["buildWordChatSystemPrompt(false)", buildWordChatSystemPrompt(false)],
    ["INDIANKANOON_SYSTEM_PROMPT", INDIANKANOON_SYSTEM_PROMPT],
    ["INDIAN_LEGAL_CONTEXT", INDIAN_LEGAL_CONTEXT],
    ["EARLIER_TURNS_PROMPT", EARLIER_TURNS_PROMPT],
    ["WEB_SEARCH_SYSTEM_PROMPT", WEB_SEARCH_SYSTEM_PROMPT],
    ["PANDIAN_WEB_SEARCH_SYSTEM_PROMPT", PANDIAN_WEB_SEARCH_SYSTEM_PROMPT],
    ["PROVIDER_WEB_READ_SYSTEM_PROMPT", PROVIDER_WEB_READ_SYSTEM_PROMPT],
    ["delegateSystemPrompt()", delegateSystemPrompt()],
];

function hits(text: string): string[] {
    return US_TERMS.filter((term) =>
        typeof term === "string" ? text.includes(term) : term.test(text),
    ).map(String);
}

describe("no US legal wording in any tool schema", () => {
    it.each(allToolSchemas)("%s", (_label, schemas) => {
        expect(hits(JSON.stringify(schemas))).toEqual([]);
    });
});

describe("no US legal wording in any prompt variant", () => {
    it.each(allPrompts)("%s", (_label, prompt) => {
        expect(prompt.length).toBeGreaterThan(0);
        expect(hits(prompt)).toEqual([]);
    });

    it("the research section is present only when research tools are on", () => {
        expect(buildSystemPrompt(true)).toContain(INDIANKANOON_SYSTEM_PROMPT);
        expect(buildSystemPrompt(false)).not.toContain("indiankanoon_");
    });
});

describe("research guidance (AC5)", () => {
    const p = INDIANKANOON_SYSTEM_PROMPT;

    it("says to read before relying and verify before citing", () => {
        expect(p).toMatch(/read the judgment before relying/i);
        expect(p).toMatch(/verify every citation before you cite/i);
    });

    it("prefers the Supreme Court and the jurisdictional High Court", () => {
        expect(p).toMatch(/Supreme Court/);
        expect(p).toMatch(/High Court with jurisdiction/);
    });

    it("asks to note bench strength", () => {
        expect(p).toMatch(/bench strength/);
    });

    it("forbids inventing citations", () => {
        expect(p).toMatch(/never invent/i);
    });

    it("tells the model ambiguous candidates are not citable until confirmed", () => {
        expect(p).toMatch(/ambiguous:[^\n]*do not cite/);
    });

    it("flags web_match as less authoritative", () => {
        expect(p).toMatch(/web_match:[^\n]*less authoritative/);
    });

    it("covers every verify status in its own line", () => {
        for (const status of ["ok", "ambiguous", "not_found", "invalid", "web_match"]) {
            expect(p).toMatch(new RegExp(`^- [^\\n]*\\b${status}\\b`, "m"));
        }
    });

    it("gives only Indian citation formats as examples", () => {
        const examples = p.match(/\{"citations":\[[^\]]*\]\}/)?.[0];
        expect(examples).toBeDefined();
        const list = JSON.parse(examples!) as { citations: string[] };
        for (const c of list.citations) {
            expect(c).toMatch(/SCC|AIR|INSC|SCR|Cri LJ/);
        }
    });
});
