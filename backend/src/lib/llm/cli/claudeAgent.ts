// Text-only model backend that runs the user's local Claude Code CLI login
// through the official Claude Agent SDK. One prompt, one turn, no tools: the
// CLI never reads or writes the user's disk on Pandian's behalf.

import { tmpdir } from "node:os";

import { reportError } from "../../observability/sentry";
import { safeError } from "../../safeError";
import type {
    CompleteProviderParams,
    LlmMessage,
    StreamCallbacks,
    StreamChatParams,
    StreamChatResult,
} from "../types";
import { cliEnv } from "./cliEnv";
import { resolveExecutable } from "./spawnUtil";
import { CliModelError, type CliFailure } from "./cliErrors";

export type ClaudeCliFailure = CliFailure;

/** The Claude CLI failed; the message is fixed text, never the CLI's own output. */
export class ClaudeCliError extends CliModelError {
    constructor(code: ClaudeCliFailure, options?: ErrorOptions) {
        super("claude", code, options);
        this.name = "ClaudeCliError";
    }
}

const ASSISTANT_ERRORS: Record<string, ClaudeCliFailure> = {
    authentication_failed: "not_logged_in",
    oauth_org_not_allowed: "not_logged_in",
    verification_required: "not_logged_in",
    rate_limit: "rate_limited",
    billing_error: "rate_limited",
};

function failureForStatus(status: number | null | undefined): ClaudeCliFailure {
    if (status === 401 || status === 403) return "not_logged_in";
    if (status === 429) return "rate_limited";
    return "failed";
}

/** A thrown SDK or spawn error, classified without keeping its text. */
function failureForThrown(error: unknown): ClaudeCliFailure {
    const code = (error as { code?: unknown } | null)?.code;
    const message = error instanceof Error ? error.message : "";
    if (
        code === "ENOENT" ||
        /\benoent\b|command not found|claude code (?:native binary|executable)[^\n]*(?:not found|missing|not installed)/i.test(message)
    ) {
        return "not_installed";
    }
    if (/not logged in|log ?in|authenticat|unauthori[sz]ed|\b401\b/i.test(message)) {
        return "not_logged_in";
    }
    if (/rate.?limit|usage limit|\b429\b/i.test(message)) return "rate_limited";
    return "failed";
}

/** `cli/claude` is the CLI's own default model; `cli/<name>` passes `<name>` through. */
function cliModel(model: string): string | undefined {
    const name = model.replace(/^cli\//, "");
    return name === "claude" ? undefined : name;
}

/** The system prompt travels as an option; the history is one text prompt. */
export function claudeCliPrompt(messages: readonly LlmMessage[]): string {
    if (messages.length === 1 && messages[0]!.role === "user") return messages[0]!.content;
    return messages
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
        .join("\n\n");
}

type RunParams = {
    model: string;
    systemPrompt?: string;
    prompt: string;
    abortSignal?: AbortSignal;
    callbacks?: StreamCallbacks;
};

async function loadSdk() {
    try {
        return await import("@anthropic-ai/claude-agent-sdk");
    } catch (error) {
        throw new ClaudeCliError("not_installed", { cause: error });
    }
}

// ADR-16: prefer the user's own installed, logged-in `claude`. On Windows only
// a real .exe: the SDK starts the file itself, without a shell, so a .cmd shim
// cannot run. Without one, the SDK's bundled binary (web and Docker installs)
// is used.
function userClaudePath(env: Record<string, string>): string | null {
    return resolveExecutable("claude", env, (candidate) =>
        process.platform !== "win32" || candidate.toLowerCase().endsWith(".exe"),
    );
}

async function run(params: RunParams): Promise<string> {
    const abort = new AbortController();
    const forward = () => abort.abort(params.abortSignal?.reason);
    if (params.abortSignal?.aborted) forward();
    else params.abortSignal?.addEventListener("abort", forward, { once: true });

    const { callbacks } = params;
    const model = cliModel(params.model);
    const aborted = () => params.abortSignal?.aborted === true;
    let text = "";
    let failure: ClaudeCliFailure | null = null;
    let failureCause: unknown;
    let q: { close(): void } | undefined;
    try {
        const env = cliEnv("claude");
        const userClaude = userClaudePath(env);
        const started = (await loadSdk()).query({
            prompt: params.prompt,
            options: {
                ...(model ? { model } : {}),
                ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
                maxTurns: 1,
                // No built-in tools at all, and nothing can prompt for permission.
                tools: [],
                permissionMode: "dontAsk",
                permissionPrompts: "none",
                // Nothing from the user's CLI settings, project files, history or MCP servers.
                settingSources: [],
                strictMcpConfig: true,
                persistSession: false,
                cwd: tmpdir(),
                env,
                ...(userClaude ? { pathToClaudeCodeExecutable: userClaude } : {}),
                includePartialMessages: true,
                abortController: abort,
            },
        });
        q = started;
        for await (const message of started) {
            if (aborted()) break;
            if (message.type === "stream_event") {
                const { event } = message;
                if (
                    event.type === "content_block_delta" &&
                    event.delta.type === "text_delta" &&
                    event.delta.text
                ) {
                    text += event.delta.text;
                    callbacks?.onActivity?.();
                    callbacks?.onContentDelta?.(event.delta.text);
                }
            } else if (message.type === "assistant" && message.error) {
                failure = ASSISTANT_ERRORS[message.error] ?? "failed";
                failureCause = new Error(`Claude CLI assistant error: ${message.error}`);
            } else if (message.type === "result") {
                if (message.subtype === "success" && !message.is_error) {
                    if (!text && message.result) {
                        text = message.result;
                        callbacks?.onContentDelta?.(text);
                    }
                    const usage = message.usage;
                    callbacks?.onUsage?.(
                        {
                            inputTokens: usage.input_tokens,
                            outputTokens: usage.output_tokens,
                            cacheReadTokens: usage.cache_read_input_tokens ?? undefined,
                            cacheWriteTokens: usage.cache_creation_input_tokens ?? undefined,
                        },
                        message.stop_reason ?? "stop",
                    );
                    failure = null;
                } else {
                    failure ??= failureForStatus(
                        "api_error_status" in message ? message.api_error_status : null,
                    );
                    failureCause ??= new Error(`Claude CLI result ${message.subtype}`);
                }
            }
        }
    } catch (error) {
        if (aborted()) throw params.abortSignal!.reason ?? error;
        if (error instanceof ClaudeCliError) {
            failure = error.code;
            failureCause = error.cause;
        } else {
            failure = failureForThrown(error);
            failureCause = error;
        }
    } finally {
        params.abortSignal?.removeEventListener("abort", forward);
        q?.close();
    }
    if (aborted()) {
        throw params.abortSignal!.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (failure) {
        const error = new ClaudeCliError(failure, { cause: failureCause });
        console.error("Claude CLI failed", failure, safeError(failureCause));
        reportError(error, { tags: { component: "claude-cli" }, level: "warning" });
        throw error;
    }
    return text;
}

export async function streamClaudeCli(params: StreamChatParams): Promise<StreamChatResult> {
    const fullText = await run({
        model: params.model,
        systemPrompt: params.systemPrompt,
        prompt: claudeCliPrompt(params.messages),
        abortSignal: params.abortSignal,
        callbacks: params.callbacks,
    });
    return { fullText };
}

export function completeClaudeCliText(params: CompleteProviderParams): Promise<string> {
    return run({
        model: params.model,
        systemPrompt: params.systemPrompt,
        prompt: params.user,
        abortSignal: params.abortSignal,
    });
}
