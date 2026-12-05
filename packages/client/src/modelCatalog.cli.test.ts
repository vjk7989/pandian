// Edge cases for the local coding CLI models (cli/*): they are a chat-composer
// only extra, outside every list a tool-using selector reads.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    ALLOWED_MODEL_IDS,
    CLI_MODELS,
    CLI_MODELS_GROUP,
    MODELS,
    SETTINGS_MODELS,
    canonicalModelId,
    getModelProvider,
    isAllowedModelId,
    isCliModelId,
    isModelAvailable,
    isRouterModelSelected,
    routerForModelId,
    type RouterSelections,
} from "./modelCatalog";
import { DIAGNOSTIC_VOCABULARY, diagnosticErrorTags, diagnosticEvent } from "./sentryPrivacy";

const CLI_IDS = ["cli/claude", "cli/codex", "cli/gemini", "cli/agy"];

describe("CLI_MODELS catalog", () => {
    it("has exactly the four CLI ids, each unique and in one group", () => {
        expect(CLI_MODELS.map((m) => m.id)).toEqual(CLI_IDS);
        expect(new Set(CLI_MODELS.map((m) => m.id)).size).toBe(CLI_IDS.length);
        for (const model of CLI_MODELS) {
            expect(model.group).toBe(CLI_MODELS_GROUP);
            expect(model.label.trim()).not.toBe("");
        }
    });

    it("never collides with a catalog, settings or allowed id", () => {
        for (const id of CLI_IDS) {
            expect(MODELS.some((m) => m.id === id)).toBe(false);
            expect(SETTINGS_MODELS.some((m) => m.id === id)).toBe(false);
            expect(ALLOWED_MODEL_IDS.has(id)).toBe(false);
        }
        // No tool-using list carries the CLI group either.
        expect(MODELS.some((m) => m.group === CLI_MODELS_GROUP)).toBe(false);
        expect(SETTINGS_MODELS.some((m) => m.group === CLI_MODELS_GROUP)).toBe(false);
    });
});

describe("isCliModelId", () => {
    it.each(CLI_IDS)("accepts %s", (id) => {
        expect(isCliModelId(id)).toBe(true);
    });

    it.each([
        "",
        "cli",
        "cli/",
        "cli/foo",
        "cli/claude-opus-5-5",
        "CLI/claude",
        "Cli/codex",
        "cli/Claude",
        " cli/claude",
        "cli/claude ",
        "cli//claude",
        "cli/claude/",
        "ollama/cli/claude",
        "openrouter/cli/claude",
        "claude",
    ])("rejects %j", (id) => {
        expect(isCliModelId(id)).toBe(false);
    });
});

describe("CLI models and the selection rules", () => {
    it("are not allowed ids (the Word add-in and settings check)", () => {
        for (const id of CLI_IDS) {
            expect(isAllowedModelId(id)).toBe(false);
            expect(isAllowedModelId(id, [])).toBe(false);
        }
    });

    it("are allowed only when a deployment configures that exact id", () => {
        expect(isAllowedModelId("cli/claude", ["cli/claude"])).toBe(true);
        expect(isAllowedModelId("cli/codex", ["cli/claude"])).toBe(false);
    });

    it("are not router ids and are always router-selected", () => {
        const none = {} as RouterSelections;
        for (const id of CLI_IDS) {
            expect(routerForModelId(id)).toBeNull();
            expect(isRouterModelSelected(id, none)).toBe(true);
        }
    });

    it("map to themselves (no legacy rename)", () => {
        for (const id of CLI_IDS) expect(canonicalModelId(id)).toBe(id);
    });

    it("are available with no keys, every key off, or every key disabled", () => {
        const off = {
            claude: { configured: false, enabled: false },
            openai: { configured: false, enabled: false },
            gemini: { configured: false, enabled: false },
        };
        for (const id of CLI_IDS) {
            expect(isModelAvailable(id, {})).toBe(true);
            expect(isModelAvailable(id, off)).toBe(true);
        }
    });

    it("does not make an unknown cli/* id or a near miss available without a key", () => {
        for (const id of ["cli/foo", "CLI/claude", "cli/claude "]) {
            expect(isModelAvailable(id, {})).toBe(false);
        }
    });

    it("leaves every catalog model's key gating unchanged", () => {
        for (const { id } of MODELS) {
            expect(getModelProvider(id)).not.toBeNull();
            expect(isModelAvailable(id, {})).toBe(false);
        }
    });
});

describe("cli provider tag in the shared Sentry allowlist", () => {
    it("keeps provider=cli on an event and on an error's key provider", () => {
        expect(DIAGNOSTIC_VOCABULARY.provider!.has("cli")).toBe(true);
        expect(diagnosticEvent({ tags: { provider: "cli" } }).tags).toMatchObject({ provider: "cli" });
        expect(diagnosticErrorTags({ name: "Error", keyProvider: "cli" })).toMatchObject({ provider: "cli" });
    });

    it.each(["CLI", "cli/claude", "cli-claude", "claude-code"])(
        "drops the near miss %j",
        (provider) => {
            expect(diagnosticEvent({ tags: { provider } }).tags ?? {}).not.toHaveProperty("provider");
        },
    );

    it("matches the backend provider vocabulary word for word", () => {
        const providerLine = (file: string) => {
            const source = readFileSync(file, "utf8");
            const match = /^\s*provider: '([^']*)',$/m.exec(source);
            expect(match, file).not.toBeNull();
            return match![1]!.split(" ").sort();
        };
        const shared = providerLine(path.resolve(__dirname, "sentryPrivacy.ts"));
        const backend = providerLine(
            path.resolve(__dirname, "../../../backend/src/lib/observability/sentryPrivacy.ts"),
        );
        expect(shared).toEqual(backend);
        expect(shared).toContain("cli");
    });
});
