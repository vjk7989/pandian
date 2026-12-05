// Edge cases for routing "cli/<name>" ids to a backend (ADR-9, M2). Both
// backends are mocked: nothing is spawned.
import { beforeEach, describe, expect, it, vi } from "vitest";

const claude = vi.hoisted(() => ({
    streamClaudeCli: vi.fn(async (..._args: unknown[]) => ({ fullText: "claude" })),
    completeClaudeCliText: vi.fn(async (..._args: unknown[]) => "claude"),
}));
vi.mock("./claudeAgent", () => claude);

const generic = vi.hoisted(() => ({
    streamGenericCli: vi.fn(async (..._args: unknown[]) => ({ fullText: "generic" })),
    completeGenericCli: vi.fn(async (..._args: unknown[]) => "generic"),
}));
vi.mock("./genericCli", () => generic);

import { ProviderConfigurationError } from "../providerErrors";
import { cliLayer } from "./index";

const messages = [{ role: "user" as const, content: "q" }];

beforeEach(() => {
    for (const fn of [...Object.values(claude), ...Object.values(generic)]) fn.mockClear();
});

describe("cliLayer routing", () => {
    it.each(["codex", "gemini", "agy"] as const)("cli/%s streams and completes on the generic backend", async (cli) => {
        await expect(cliLayer.stream({ model: `cli/${cli}`, systemPrompt: "", messages })).resolves.toEqual({ fullText: "generic" });
        await expect(cliLayer.complete({ model: `cli/${cli}`, user: "q" })).resolves.toBe("generic");
        expect(generic.streamGenericCli).toHaveBeenCalledWith(cli, expect.objectContaining({ model: `cli/${cli}` }));
        expect(generic.completeGenericCli).toHaveBeenCalledWith(cli, expect.objectContaining({ user: "q" }));
        expect(claude.streamClaudeCli).not.toHaveBeenCalled();
    });

    it("cli/claude stays on the Agent SDK path", async () => {
        await cliLayer.stream({ model: "cli/claude", systemPrompt: "", messages });
        expect(claude.streamClaudeCli).toHaveBeenCalledTimes(1);
        expect(generic.streamGenericCli).not.toHaveBeenCalled();
    });

    it.each(["cli/codex-5", "cli/CODEX", "cli/Gemini", "cli/agy2", "cli/codex ", "cli/", "cli/gemini-pro"])(
        "rejects %j as unsupported without running a backend",
        async (model) => {
            await expect(cliLayer.stream({ model, systemPrompt: "", messages })).rejects.toBeInstanceOf(ProviderConfigurationError);
            await expect(cliLayer.complete({ model, user: "q" })).rejects.toBeInstanceOf(ProviderConfigurationError);
            expect(generic.streamGenericCli).not.toHaveBeenCalled();
            expect(generic.completeGenericCli).not.toHaveBeenCalled();
            expect(claude.streamClaudeCli).not.toHaveBeenCalled();
        },
    );

    it("refuses a tool-requiring stream on a generic CLI before spawning", async () => {
        await expect(
            cliLayer.stream({ model: "cli/codex", systemPrompt: "", messages, requireTools: true }),
        ).rejects.toBeInstanceOf(ProviderConfigurationError);
        expect(generic.streamGenericCli).not.toHaveBeenCalled();
    });
});
