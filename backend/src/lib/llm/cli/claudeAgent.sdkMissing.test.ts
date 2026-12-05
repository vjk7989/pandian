// The Claude Agent SDK package is absent (an install without the optional
// dependency, or a pruned image). The adapter must report "not installed"
// with its fixed message, not the module loader's error text or paths.

import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@anthropic-ai/claude-agent-sdk", () => {
    throw Object.assign(
        new Error(
            "Cannot find package '@anthropic-ai/claude-agent-sdk' imported from C:\\Users\\me\\secret\\backend\\src\\lib\\llm\\cli\\claudeAgent.ts",
        ),
        { code: "ERR_MODULE_NOT_FOUND" },
    );
});

import { ClaudeCliError, completeClaudeCliText, streamClaudeCli } from "./claudeAgent";

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

it("streamClaudeCli maps a missing SDK to not_installed", async () => {
    const error = await streamClaudeCli({
        model: "cli/claude",
        systemPrompt: "",
        messages: [{ role: "user", content: "Hi" }],
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ClaudeCliError);
    expect(error.code).toBe("not_installed");
    expect(error.message).not.toContain("Cannot find package");
    expect(error.message).not.toContain("C:\\Users");
});

it("completeClaudeCliText maps a missing SDK to not_installed", async () => {
    const error = await completeClaudeCliText({ model: "cli/claude", user: "q" }).catch((e) => e);
    expect(error).toBeInstanceOf(ClaudeCliError);
    expect(error.code).toBe("not_installed");
});
