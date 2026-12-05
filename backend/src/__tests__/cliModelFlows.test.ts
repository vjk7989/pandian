// Product flows that pick or check a model, run with a "cli/<name>" model
// (ADR-9, M1b): titles, tabular reviews, playbooks and the memory curator.
// The Claude CLI adapter is mocked; nothing is spawned.
import { beforeEach, describe, expect, it, vi } from "vitest";

const claude = vi.hoisted(() => ({
    streamClaudeCli: vi.fn(async () => ({ fullText: "cli answer" })),
    completeClaudeCliText: vi.fn(async () => "Contract Review Notes"),
}));
vi.mock("../lib/llm/cli/claudeAgent", () => claude);

import { streamChatWithTools } from "../lib/llm";
import { ProviderConfigurationError } from "../lib/llm/providerErrors";
import { NonRetryableJobError } from "../lib/dbq/runner";
import { titleModelForChat } from "../lib/modelSelection";
import { generateAssistantChatTitle } from "../modules/chat/chat.title";
import { missingModelApiKey } from "../modules/tabular/tabular.shared";
import { playbookModelAvailability } from "../modules/playbooks/playbooks.operations";
import {
    memoryCuratorModelForChat,
    memoryJobFailure,
    memoryModelFailure,
    MEMORY_CURATOR_WRITE_TOOL,
} from "../modules/memory/memory.curator";

beforeEach(() => vi.clearAllMocks());

describe("chat titles for a cli chat", () => {
    it("generates the title on the chat's own cli model", async () => {
        const model = titleModelForChat("cli/claude");
        await expect(
            generateAssistantChatTitle({ model, message: "Review this NDA", apiKeys: {} }),
        ).resolves.toBe("Contract Review Notes");
        expect(claude.completeClaudeCliText).toHaveBeenCalledWith(
            expect.objectContaining({ model: "cli/claude", maxTokens: 64 }),
        );
    });

    it("a failing CLI surfaces as a title failure, not a hang", async () => {
        claude.completeClaudeCliText.mockRejectedValueOnce(new Error("not logged in"));
        await expect(
            generateAssistantChatTitle({ model: "cli/claude", message: "x", apiKeys: {} }),
        ).rejects.toThrow("not logged in");
    });
});

describe("tabular reviews with a cli model", () => {
    it.each(["cli/claude", "cli/claude-sonnet"])("%s needs no API key", (model) => {
        expect(missingModelApiKey(model, {})).toBeNull();
    });

    it("a turned-off cli provider is still not reported as a missing key", () => {
        // Documents: like ollama, cli short-circuits before the disabled check,
        // so a review model on a turned-off cli provider is not refused here
        // (the provider-level check refuses it when the model runs).
        expect(missingModelApiKey("cli/claude", { disabledProviders: ["cli"] })).toBeNull();
    });

    it("non-cli models still need their key (AC3)", () => {
        expect(missingModelApiKey("claude-sonnet-5-5", {})).toMatchObject({
            provider: "claude",
            model: "claude-sonnet-5-5",
        });
        expect(missingModelApiKey("ollama/llama3", {})).toBeNull();
    });
});

describe("playbooks with a cli model", () => {
    it("are available with no API key", () => {
        expect(playbookModelAvailability("cli/claude", {})).toEqual({ available: true });
    });

    it("name the cli provider when it is turned off", () => {
        expect(
            playbookModelAvailability("cli/claude", { disabledProviders: ["cli"] }),
        ).toEqual({ available: false, reason: "Local CLI login API key is not configured." });
    });

    it("a playbook review that offers a source-reading tool still runs, without the tool", async () => {
        // completeReviewWithSources (playbooks.operations.ts:2426) advertises
        // read_source without requireTools: on a cli model the call runs and
        // the tool is silently unavailable, so supplementary documents are
        // never read. Documented as a known limitation.
        const runTools = vi.fn();
        await expect(
            streamChatWithTools({
                model: "cli/claude",
                systemPrompt: "review",
                messages: [{ role: "user", content: "p" }],
                tools: [MEMORY_CURATOR_WRITE_TOOL],
                runTools,
            }),
        ).resolves.toEqual({ fullText: "cli answer" });
        expect(runTools).not.toHaveBeenCalled();
    });
});

describe("the memory curator after a cli chat", () => {
    const capabilityError = () =>
        streamChatWithTools({
            model: memoryCuratorModelForChat({ chatModel: "cli/claude" }),
            systemPrompt: "curate",
            messages: [{ role: "user", content: "t" }],
            tools: [MEMORY_CURATOR_WRITE_TOOL],
            requireTools: true,
        }).catch((error: unknown) => error);

    it("defaults to the cli chat model, which cannot run a tool-requiring curator", async () => {
        expect(memoryCuratorModelForChat({ chatModel: "cli/claude" })).toBe("cli/claude");
        expect(
            memoryCuratorModelForChat({ chatModel: "cli/claude", apiKeys: {} }),
        ).toBe("cli/claude");
        const error = await capabilityError();
        expect(error).toBeInstanceOf(ProviderConfigurationError);
        expect((error as Error).message).toMatch(/cannot use tools/);
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("a configured curator model avoids the failure", () => {
        expect(
            memoryCuratorModelForChat({
                chatModel: "cli/claude",
                memoryCuratorModel: "claude-haiku-4-5",
                apiKeys: { claude: "k" },
            }),
        ).toBe("claude-haiku-4-5");
    });

    it("does not retry a curator run that a cli model can never perform", async () => {
        const failure = memoryJobFailure(memoryModelFailure(await capabilityError()));
        expect(failure).toBeInstanceOf(NonRetryableJobError);
    });
});
