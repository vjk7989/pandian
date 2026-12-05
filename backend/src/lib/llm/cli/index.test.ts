import { beforeEach, describe, expect, it, vi } from "vitest";

const claude = vi.hoisted(() => ({
    streamClaudeCli: vi.fn(async () => ({ fullText: "cli answer" })),
    completeClaudeCliText: vi.fn(async () => "cli text"),
}));
vi.mock("./claudeAgent", () => claude);

import { providerForModel, resolveModel, reasoningLevelsForModel, normalizeReasoningLevelForModel } from "../models";
import { hasApiKeyForModel } from "../../modelSelection";
import { completeWithProvider, streamWithProvider } from "../providers";
import { ProviderConfigurationError } from "../providerErrors";

const stream = (model: string, extra: object = {}) =>
    streamWithProvider({
        model,
        systemPrompt: "S",
        messages: [{ role: "user", content: "Hi" }],
        ...extra,
    });

beforeEach(() => vi.clearAllMocks());

describe("the CLI model layer", () => {
    it.each(["cli/claude", "cli/claude-sonnet"])("runs %s on the Claude adapter", async (model) => {
        await expect(stream(model)).resolves.toEqual({ fullText: "cli answer" });
        expect(claude.streamClaudeCli).toHaveBeenCalledWith(expect.objectContaining({ model }));
    });

    it("completes on the Claude adapter too", async () => {
        await expect(completeWithProvider({ model: "cli/claude", user: "q" })).resolves.toBe("cli text");
        expect(claude.completeClaudeCliText).toHaveBeenCalled();
    });

    it("fails an unknown CLI backend with a fixed typed error", async () => {
        const error = await stream("cli/mystery").catch((e) => e);
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect(error.message).toBe("This CLI model is not supported.");
        await expect(completeWithProvider({ model: "cli/mystery", user: "q" })).rejects.toBeInstanceOf(
            ProviderConfigurationError,
        );
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("refuses a turn that requires tools instead of answering without them", async () => {
        const error = await stream("cli/claude", { requireTools: true }).catch((e) => e);
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect(error.message).toMatch(/cannot use tools/);
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("does not send other model ids to the CLI layer", async () => {
        await stream("claude-sonnet-5-5").catch(() => {});
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });
});

describe("cli/* model ids", () => {
    it("are accepted, belong to the cli provider and need no API key", () => {
        expect(resolveModel("cli/claude-sonnet", "")).toBe("cli/claude-sonnet");
        expect(resolveModel("cli/bad id", "")).toBe("");
        expect(providerForModel("cli/claude")).toBe("cli");
        expect(hasApiKeyForModel("cli/claude", {})).toBe(true);
    });

    it("have no reasoning levels to choose from, even for a Claude name", () => {
        expect(reasoningLevelsForModel("cli/claude-opus-5-5")).toEqual(["none"]);
        expect(normalizeReasoningLevelForModel("cli/claude", "high")).toBe("none");
    });
});
