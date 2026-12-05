import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
    query: vi.fn(),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: sdk.query }));

import {
    ClaudeCliError,
    claudeCliPrompt,
    completeClaudeCliText,
    streamClaudeCli,
} from "./claudeAgent";

type Msg = Record<string, unknown>;

const delta = (text: string): Msg => ({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
});
const success = (result = "done"): Msg => ({
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    stop_reason: "end_turn",
    usage: {
        input_tokens: 11,
        output_tokens: 7,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: null,
    },
});

/** A fake Query: an async iterable over `messages`, then optionally a throw. */
function fakeQuery(messages: Msg[], thrown?: unknown) {
    const close = vi.fn();
    const q = {
        close,
        async *[Symbol.asyncIterator]() {
            for (const m of messages) yield m;
            if (thrown !== undefined) throw thrown;
        },
    };
    sdk.query.mockReturnValueOnce(q);
    return close;
}

const base = {
    model: "cli/claude-sonnet",
    systemPrompt: "Be brief.",
    messages: [{ role: "user" as const, content: "Hi" }],
};

beforeEach(() => {
    sdk.query.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("claudeCliPrompt", () => {
    it("sends a lone user message as is", () => {
        expect(claudeCliPrompt([{ role: "user", content: "Hi" }])).toBe("Hi");
    });

    it("labels a longer history in order", () => {
        expect(
            claudeCliPrompt([
                { role: "user", content: "Q1" },
                { role: "assistant", content: "A1" },
                { role: "user", content: "Q2" },
            ]),
        ).toBe("User: Q1\n\nAssistant: A1\n\nUser: Q2");
    });
});

describe("streamClaudeCli", () => {
    it("runs one tool-less turn with the system prompt and model", async () => {
        fakeQuery([success("ok")]);
        const controller = new AbortController();

        await streamClaudeCli({ ...base, abortSignal: controller.signal });

        const [{ prompt, options }] = sdk.query.mock.calls[0]!;
        expect(prompt).toBe("Hi");
        expect(options).toMatchObject({
            model: "claude-sonnet",
            systemPrompt: "Be brief.",
            maxTurns: 1,
            tools: [],
            permissionMode: "dontAsk",
            permissionPrompts: "none",
            settingSources: [],
            persistSession: false,
            includePartialMessages: true,
        });
        expect(options.abortController).toBeInstanceOf(AbortController);
    });

    it("leaves the model to the CLI for cli/claude", async () => {
        fakeQuery([success()]);
        await streamClaudeCli({ ...base, model: "cli/claude" });
        expect(sdk.query.mock.calls[0]![0].options).not.toHaveProperty("model");
    });

    it("streams text deltas in order and returns the full text and usage", async () => {
        fakeQuery([
            { type: "system", subtype: "init" },
            delta("Hel"),
            { type: "stream_event", event: { type: "message_start" } },
            delta("lo"),
            success("Hello"),
        ]);
        const events: string[] = [];

        const result = await streamClaudeCli({
            ...base,
            callbacks: {
                onContentDelta: (t) => events.push(`delta:${t}`),
                onUsage: (u, reason) => events.push(`usage:${u.inputTokens}/${u.outputTokens}/${u.cacheReadTokens}/${reason}`),
            },
        });

        expect(result).toEqual({ fullText: "Hello" });
        expect(events).toEqual(["delta:Hel", "delta:lo", "usage:11/7/3/end_turn"]);
    });

    it("falls back to the result text when nothing streamed", async () => {
        fakeQuery([success("whole")]);
        const onContentDelta = vi.fn();

        const result = await streamClaudeCli({ ...base, callbacks: { onContentDelta } });

        expect(result.fullText).toBe("whole");
        expect(onContentDelta).toHaveBeenCalledWith("whole");
    });

    it("stops the subprocess and rethrows the reason when aborted mid-stream", async () => {
        const controller = new AbortController();
        const close = vi.fn();
        sdk.query.mockReturnValueOnce({
            close,
            async *[Symbol.asyncIterator]() {
                yield delta("partial");
                controller.abort(new DOMException("Stopped", "AbortError"));
                throw new Error("query aborted");
            },
        });

        await expect(
            streamClaudeCli({ ...base, abortSignal: controller.signal }),
        ).rejects.toMatchObject({ name: "AbortError" });

        expect(close).toHaveBeenCalled();
        expect(sdk.query.mock.calls[0]![0].options.abortController.signal.aborted).toBe(true);
    });

    it("does not start when already aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        fakeQuery([success()]);

        await expect(
            streamClaudeCli({ ...base, abortSignal: controller.signal }),
        ).rejects.toBeDefined();
        expect(sdk.query.mock.calls[0]![0].options.abortController.signal.aborted).toBe(true);
    });
});

describe("failures", () => {
    const RAW = "SECRET raw cli output /home/me/.claude token=abc";

    it.each([
        ["a missing binary", () => fakeQuery([], Object.assign(new Error(RAW), { code: "ENOENT" })), "not_installed"],
        ["a login error", () => fakeQuery([], new Error(`${RAW} Not logged in`)), "not_logged_in"],
        ["a rate limit throw", () => fakeQuery([], new Error(`${RAW} rate limit`)), "rate_limited"],
        ["an unknown throw", () => fakeQuery([], new Error(RAW)), "failed"],
        [
            "an authentication_failed assistant error",
            () => fakeQuery([{ type: "assistant", error: "authentication_failed" }, { type: "result", subtype: "success", is_error: true, result: RAW }]),
            "not_logged_in",
        ],
        [
            "a rate_limit assistant error",
            () => fakeQuery([{ type: "assistant", error: "rate_limit" }, { type: "result", subtype: "success", is_error: true, result: RAW }]),
            "rate_limited",
        ],
        [
            "a 429 result",
            () => fakeQuery([{ type: "result", subtype: "error_during_execution", is_error: true, api_error_status: 429, errors: [RAW] }]),
            "rate_limited",
        ],
        [
            "a 401 result",
            () => fakeQuery([{ type: "result", subtype: "error_during_execution", is_error: true, api_error_status: 401, errors: [RAW] }]),
            "not_logged_in",
        ],
        [
            "any other error result",
            () => fakeQuery([{ type: "result", subtype: "error_max_turns", is_error: true, errors: [RAW] }]),
            "failed",
        ],
    ] as const)("maps %s to %s without leaking CLI output", async (_label, arrange, code) => {
        arrange();

        const error = await streamClaudeCli(base).catch((e) => e);

        expect(error).toBeInstanceOf(ClaudeCliError);
        expect(error.code).toBe(code);
        expect(error.kind).toBe(`llm.claude_cli_${code}`);
        expect(error.message).not.toContain("SECRET");
        const logged = JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls);
        expect(logged).not.toContain("SECRET");
    });

    it("closes the subprocess after a failure", async () => {
        const close = fakeQuery([], new Error("boom"));
        await streamClaudeCli(base).catch(() => {});
        expect(close).toHaveBeenCalled();
    });
});

describe("completeClaudeCliText", () => {
    it("returns the answer for a one-shot prompt", async () => {
        fakeQuery([delta("42"), success("42")]);

        const text = await completeClaudeCliText({
            model: "cli/claude",
            systemPrompt: "Answer.",
            user: "6x7?",
        });

        expect(text).toBe("42");
        expect(sdk.query.mock.calls[0]![0]).toMatchObject({
            prompt: "6x7?",
            options: { systemPrompt: "Answer.", maxTurns: 1, tools: [] },
        });
    });
});

describe("subprocess environment", () => {
    it("passes the CLI's login and config variables but none of the backend's secrets", async () => {
        vi.stubEnv("PATH", "/usr/bin");
        vi.stubEnv("HOME", "/home/me");
        vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "login");
        vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "secret");
        vi.stubEnv("ANTHROPIC_API_KEY", "secret");
        vi.stubEnv("OPENAI_API_KEY", "secret");
        try {
            fakeQuery([success()]);
            await streamClaudeCli(base);
        } finally {
            vi.unstubAllEnvs();
        }

        const { env, strictMcpConfig } = sdk.query.mock.calls[0]![0].options;
        expect(strictMcpConfig).toBe(true);
        expect(env).toMatchObject({
            PATH: "/usr/bin",
            HOME: "/home/me",
            CLAUDE_CODE_OAUTH_TOKEN: "login",
        });
        expect(Object.keys(env)).not.toEqual(
            expect.arrayContaining(["SUPABASE_SERVICE_ROLE_KEY"]),
        );
        expect(env).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
        expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
        expect(env).not.toHaveProperty("OPENAI_API_KEY");
    });
});
