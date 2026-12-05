// Edge cases for the "cli/<name>" model ids (ADR-9, M1b): which ids are
// accepted, that resolveModel, providerForModel and the CLI router agree about
// them, and that non-cli ids behave as before. The adapter and Pi are mocked;
// no real Claude CLI is ever spawned.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const claude = vi.hoisted(() => ({
    streamClaudeCli: vi.fn(async () => ({ fullText: "cli answer" })),
    completeClaudeCliText: vi.fn(async () => "cli text"),
}));
vi.mock("./claudeAgent", () => claude);

const pi = vi.hoisted(() => ({
    streamPi: vi.fn(async () => ({ fullText: "pi answer" })),
    completePiText: vi.fn(async () => "pi text"),
}));
vi.mock("../pi/index", () => pi);

import {
    builtInModelIds,
    normalizeReasoningLevelForModel,
    providerForModel,
    reasoningLevelsForModel,
    resolveModel,
} from "../models";
import {
    hasApiKeyForModel,
    resolveEffectiveChatModel,
    sameProviderModels,
    subagentModelFor,
    titleModelForChat,
} from "../../modelSelection";
import { completeWithProvider, streamWithProvider } from "../providers";
import { ProviderConfigurationError } from "../providerErrors";
import { usableProviderFor } from "../providerConfig";
import { resetModelRegistryCache } from "../registry";
import type { Db } from "../../supabase";

const stream = (model: string, extra: object = {}) =>
    streamWithProvider({
        model,
        systemPrompt: "S",
        messages: [{ role: "user", content: "Hi" }],
        ...extra,
    });

const UNSUPPORTED = "This CLI model is not supported.";
const originalDesktop = process.env.PANDIAN_DESKTOP_BACKEND;
const originalConfig = process.env.PANDIAN_MODEL_CONFIG_JSON;

beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PANDIAN_DESKTOP_BACKEND;
});

afterEach(() => {
    if (originalDesktop === undefined) delete process.env.PANDIAN_DESKTOP_BACKEND;
    else process.env.PANDIAN_DESKTOP_BACKEND = originalDesktop;
    if (originalConfig === undefined) delete process.env.PANDIAN_MODEL_CONFIG_JSON;
    else process.env.PANDIAN_MODEL_CONFIG_JSON = originalConfig;
    resetModelRegistryCache();
});

describe("cli/* id shapes (AC2)", () => {
    // Accepted ids: resolveModel keeps them, they belong to "cli", and the
    // router sends every one that starts with "claude" to the Claude adapter.
    it.each([
        "cli/claude",
        "cli/claude-sonnet",
        "cli/claude-opus-5-5",
        "cli/claude.4",
        "cli/claude_x",
        "cli/9claude",
    ])("accepts %s by shape", (id) => {
        expect(resolveModel(id, "fallback")).toBe(id);
        expect(providerForModel(id)).toBe("cli");
        expect(hasApiKeyForModel(id, {})).toBe(true);
    });

    // Rejected ids fall back; none of them may reach a model call.
    it.each([
        ["empty name", "cli/"],
        ["double slash", "cli//claude"],
        ["space", "cli/claude sonnet"],
        ["leading space", "cli/ claude"],
        ["trailing newline", "cli/claude\n"],
        ["path traversal", "cli/../x"],
        ["nested segment", "cli/claude/x"],
        ["leading dot", "cli/.claude"],
        ["leading dash (CLI flag shape)", "cli/-claude"],
        ["backslash (Windows path)", "cli/..\\x"],
        ["bare prefix", "cli"],
        ["other prefix", "clix/claude"],
        ["embedded prefix", "my-cli/claude"],
        ["shell metacharacter", "cli/claude;rm"],
        ["quote", 'cli/claude"'],
    ])("rejects %s (%j)", (_label, id) => {
        expect(resolveModel(id, "fallback")).toBe("fallback");
    });

    it("an id providerForModel calls cli but resolveModel rejects never reaches the adapter by validation", () => {
        // providerForModel is prefix-only, so it labels these "cli"; validation
        // (resolveModel) is the gate that refuses them.
        for (const id of ["cli/", "cli//claude", "cli/../x", "cli/claude sonnet"]) {
            expect(providerForModel(id)).toBe("cli");
            expect(resolveModel(id, "")).toBe("");
        }
    });

    it.each(["cli", "clix/claude", "my-cli/claude"])(
        "does not attribute %s to the cli provider",
        (id) => {
            expect(() => providerForModel(id)).toThrow(/Unknown model id/);
        },
    );

    it("caps the name at 64 characters", () => {
        const ok = `cli/${"a".repeat(64)}`;
        expect(resolveModel(ok, "")).toBe(ok);
        expect(resolveModel(`${ok}a`, "")).toBe("");
    });

    // Only the lower-case prefix is a CLI id, as in providerForModel and the router.
    it("rejects an upper-case CLI/ prefix like the rest of the model layer", () => {
        expect(resolveModel("CLI/claude", "")).toBe("");
    });

    it("rejects the upper-case CLI/ id at chat model resolution without a raw error", async () => {
        // An id the backend cannot serve is a typed 4xx, not a thrown Error.
        const outcome = await resolveEffectiveChatModel({
            requested: "CLI/claude",
            apiKeys: {},
            userId: "u1",
            db: {} as Db,
        });
        expect(outcome).toMatchObject({ ok: false, status: 400, code: "model_unavailable" });
    });

    it("rejects cli/Claude at validation, and the router refuses it too", async () => {
        expect(resolveModel("cli/Claude", "")).toBe("");
        expect(providerForModel("cli/Claude")).toBe("cli");
        const error = await stream("cli/Claude").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect((error as Error).message).toBe(UNSUPPORTED);
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("is consistent about cli/Claude: validation and router agree", async () => {
        const accepted = resolveModel("cli/Claude", "") !== "";
        const routed = await stream("cli/Claude").then(
            () => true,
            () => false,
        );
        expect(accepted).toBe(routed);
    });
});

describe("the CLI router (AC1)", () => {
    it.each(["cli/claudeX", "cli/claude.4", "cli/claude_x"])(
        "sends %s (name starts with claude) to the Claude adapter",
        async (model) => {
            await expect(stream(model)).resolves.toEqual({ fullText: "cli answer" });
            expect(claude.streamClaudeCli).toHaveBeenCalledTimes(1);
        },
    );

    it.each(["cli/", "cli//claude", "cli/9claude", "cli/xclaude", "cli/../claude"])(
        "fails %s with the fixed typed error and never calls an adapter",
        async (model) => {
            const error = await stream(model).catch((e: unknown) => e);
            expect(error).toBeInstanceOf(ProviderConfigurationError);
            expect((error as Error).message).toBe(UNSUPPORTED);
            // The message never echoes the id.
            expect((error as Error).message).not.toContain(model.slice(4) || "§");
            expect(claude.streamClaudeCli).not.toHaveBeenCalled();
            expect(pi.streamPi).not.toHaveBeenCalled();
        },
    );

    it("an unknown backend that also requires tools fails as unsupported, not as a tool refusal", async () => {
        const error = await stream("cli/mystery", { requireTools: true }).catch((e: unknown) => e);
        expect((error as Error).message).toBe(UNSUPPORTED);
    });

    it("refuses requireTools before the adapter even when tools are supplied", async () => {
        const tools = [
            { type: "function", function: { name: "t", description: "d", parameters: {} } },
        ];
        const error = await stream("cli/claude", { requireTools: true, tools }).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect((error as Error).message).toBe(
            "CLI models cannot use tools. Choose another model for this task.",
        );
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("requireTools: false streams normally", async () => {
        await expect(stream("cli/claude", { requireTools: false })).resolves.toEqual({
            fullText: "cli answer",
        });
    });

    it("hands the adapter reasoning normalised to none", async () => {
        await stream("cli/claude-opus-5-5", { reasoning: "high" });
        expect(claude.streamClaudeCli).toHaveBeenCalledWith(
            expect.objectContaining({ reasoning: "none" }),
        );
    });

    it("does not retry the adapter when it fails", async () => {
        claude.streamClaudeCli.mockRejectedValueOnce(new Error("boom"));
        await expect(stream("cli/claude", { reasoning: "high" })).rejects.toThrow("boom");
        expect(claude.streamClaudeCli).toHaveBeenCalledTimes(1);
    });

    it("forwards an abort signal to the adapter", async () => {
        const controller = new AbortController();
        await stream("cli/claude", { abortSignal: controller.signal });
        expect(claude.streamClaudeCli).toHaveBeenCalledWith(
            expect.objectContaining({ abortSignal: controller.signal }),
        );
    });

    it("runs ahead of Pi on the desktop backend", async () => {
        process.env.PANDIAN_DESKTOP_BACKEND = "1";
        await expect(stream("cli/claude")).resolves.toEqual({ fullText: "cli answer" });
        await expect(completeWithProvider({ model: "cli/claude", user: "q" })).resolves.toBe(
            "cli text",
        );
        expect(pi.streamPi).not.toHaveBeenCalled();
        expect(pi.completePiText).not.toHaveBeenCalled();
    });

    it("still runs non-cli models on Pi on the desktop backend (AC3)", async () => {
        process.env.PANDIAN_DESKTOP_BACKEND = "1";
        await expect(stream("claude-sonnet-5-5")).resolves.toEqual({ fullText: "pi answer" });
        await expect(
            completeWithProvider({ model: "gpt-6-luna", user: "q" }),
        ).resolves.toBe("pi text");
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
        expect(claude.completeClaudeCliText).not.toHaveBeenCalled();
    });

    it("completes an unknown backend with the same fixed error", async () => {
        const error = await completeWithProvider({ model: "cli/", user: "q" }).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect((error as Error).message).toBe(UNSUPPORTED);
    });
});

describe("Pi targets", () => {
    it("refuses a cli model on Pi with a typed error (layer ordering guard)", async () => {
        const { resolvePiTarget } = await vi.importActual<typeof import("../pi/targets")>(
            "../pi/targets",
        );
        expect(() => resolvePiTarget({} as never, "cli/claude", {})).toThrow(
            ProviderConfigurationError,
        );
        expect(() => resolvePiTarget({} as never, "cli/claude", {})).toThrow(
            "A CLI model does not run on Pi.",
        );
    });

    it("a user who turned the cli provider off is refused before any target", () => {
        expect(() =>
            usableProviderFor("cli/claude", { disabledProviders: ["cli"] }),
        ).toThrow(ProviderConfigurationError);
        expect(hasApiKeyForModel("cli/claude", { disabledProviders: ["cli"] })).toBe(false);
    });
});

describe("reasoning levels (AC2, AC3)", () => {
    it.each(["cli/claude", "cli/claude-opus-5-5", "cli/claude-fable-5-1", "cli/gpt-6-astra"])(
        "%s offers only none, whatever its name looks like",
        (model) => {
            expect(reasoningLevelsForModel(model)).toEqual(["none"]);
            for (const level of ["none", "low", "medium", "high", "max"] as const) {
                expect(normalizeReasoningLevelForModel(model, level)).toBe("none");
            }
            expect(normalizeReasoningLevelForModel(model, undefined)).toBeUndefined();
        },
    );

    it("real claude-opus-5-5 keeps its always-on levels", () => {
        const levels = reasoningLevelsForModel("claude-opus-5-5");
        expect(levels).not.toContain("none");
        expect(levels.length).toBeGreaterThan(1);
        expect(normalizeReasoningLevelForModel("claude-opus-5-5", "none")).not.toBe("none");
    });

    it("router-wrapped Claude ids are untouched by the cli rule", () => {
        expect(reasoningLevelsForModel("openrouter/anthropic/claude-opus-5-5")).toEqual(
            reasoningLevelsForModel("claude-opus-5-5"),
        );
        expect(reasoningLevelsForModel("vertex/claude-opus-5-5")).toEqual(
            reasoningLevelsForModel("claude-opus-5-5"),
        );
    });
});

describe("provider-branching helpers handle cli deliberately", () => {
    it("title model for a cli chat is the chat model", () => {
        expect(titleModelForChat("cli/claude")).toBe("cli/claude");
        expect(titleModelForChat("cli/claude-sonnet", null)).toBe("cli/claude-sonnet");
        // An explicit title override still wins.
        expect(titleModelForChat("cli/claude", "gpt-6-luna")).toBe("gpt-6-luna");
    });

    it("subagents of a cli chat run on the same cli model", () => {
        for (const tier of ["light", "standard", "same"] as const) {
            expect(subagentModelFor("cli/claude", tier)).toBe("cli/claude");
        }
    });

    it("a cli chat offers no other built-in models to delegate to", () => {
        expect(sameProviderModels("cli/claude", {})).toEqual([]);
        expect(builtInModelIds().some((id) => id.startsWith("cli/"))).toBe(false);
    });

    it("resolves a requested cli model with no API keys at all", async () => {
        await expect(
            resolveEffectiveChatModel({
                requested: "cli/claude",
                apiKeys: {},
                userId: "u1",
                db: {} as Db,
            }),
        ).resolves.toEqual({ ok: true, model: "cli/claude", source: "request" });
    });

    it("reports a turned-off cli provider as unavailable, not as a missing key", async () => {
        await expect(
            resolveEffectiveChatModel({
                requested: "cli/claude",
                apiKeys: { disabledProviders: ["cli"] },
                userId: "u1",
                db: {} as Db,
            }),
        ).resolves.toMatchObject({ ok: false, status: 422, code: "model_unavailable" });
    });

    it("rejects a malformed cli id as unavailable", async () => {
        await expect(
            resolveEffectiveChatModel({
                requested: "cli/../x",
                apiKeys: {},
                userId: "u1",
                db: {} as Db,
            }),
        ).resolves.toMatchObject({ ok: false, status: 400, code: "model_unavailable" });
    });
});

describe("non-cli ids are unchanged (AC3)", () => {
    it.each([
        ["claude-sonnet-5-5", "claude"],
        ["gemini-3.8-flash", "gemini"],
        ["gpt-6-luna", "openai"],
        ["ollama/llama3", "ollama"],
        ["openrouter/anthropic/claude-sonnet-4.5", "openrouter"],
    ])("%s still belongs to %s", (model, provider) => {
        expect(providerForModel(model)).toBe(provider);
    });

    it("first-party models still need their key", () => {
        expect(hasApiKeyForModel("claude-sonnet-5-5", {})).toBe(false);
        expect(hasApiKeyForModel("claude-sonnet-5-5", { claude: "k" })).toBe(true);
        expect(hasApiKeyForModel("ollama/llama3", {})).toBe(true);
    });

    it("first-party title models still step down", () => {
        expect(titleModelForChat("claude-fable-5-1")).toBe("claude-haiku-4-5");
    });

    it("a first-party chat still delegates within its provider", () => {
        const models = sameProviderModels("claude-sonnet-5-5", { claude: "k" });
        expect(models.length).toBeGreaterThan(0);
        expect(models.every((id) => providerForModel(id) === "claude")).toBe(true);
    });

    it("an operator-declared model id outranks the cli prefix in provider inference", () => {
        // Documents a collision: a deployment model named "cli/claude" is an
        // openai-compatible endpoint to providerForModel, but the model-layer
        // router still sends it to the CLI by prefix (providers.ts:41).
        process.env.PANDIAN_MODEL_CONFIG_JSON = JSON.stringify({
            models: [
                {
                    id: "cli/claude",
                    provider: "openai-compatible",
                    location: "cloud",
                    apiModel: "upstream",
                    baseUrl: "https://models.example.test/v1",
                },
            ],
        });
        resetModelRegistryCache();
        expect(providerForModel("cli/claude")).toBe("openai-compatible");
    });

    it("an operator-declared cli/claude is still served by the CLI layer", async () => {
        process.env.PANDIAN_MODEL_CONFIG_JSON = JSON.stringify({
            models: [
                {
                    id: "cli/claude",
                    provider: "openai-compatible",
                    location: "cloud",
                    apiModel: "upstream",
                    baseUrl: "https://models.example.test/v1",
                },
            ],
        });
        resetModelRegistryCache();
        await stream("cli/claude");
        expect(claude.streamClaudeCli).toHaveBeenCalled();
    });
});
