// Text-only model backend that runs the user's local Claude Code CLI login
// through the official Claude Agent SDK. One prompt, one turn, no tools: the
// CLI never reads or writes the user's disk on Pandian's behalf.

import { tmpdir } from "node:os";

import { reportError } from "../../observability/sentry";
import { identifyApplicationError } from "../../observability/sentryPrivacy";
import { safeError } from "../../safeError";
import { UserFacingError } from "../../userFacingError";
import type {
    CompleteProviderParams,
    LlmMessage,
    StreamCallbacks,
    StreamChatParams,
    StreamChatResult,
} from "../types";

export type ClaudeCliFailure =
    | "not_installed"
    | "not_logged_in"
    | "rate_limited"
    | "failed";

const MESSAGES: Record<ClaudeCliFailure, string> = {
    not_installed:
        "Claude Code is not installed on this computer. Install it, sign in with `claude`, then try again.",
    not_logged_in:
        "Claude Code is not signed in. Run `claude` in a terminal to log in, then try again.",
    rate_limited:
        "Your Claude Code plan has hit its usage limit. Wait a while, then try again.",
    failed: "Claude Code could not answer. Try again.",
};

/** The CLI failed; the message is fixed text, never the CLI's own output. */
export class ClaudeCliError extends UserFacingError {
    readonly kind: string;

    constructor(
        readonly code: ClaudeCliFailure,
        options?: ErrorOptions,
    ) {
        super(MESSAGES[code], options);
        this.name = "ClaudeCliError";
        this.kind = `llm.claude_cli_${code}`;
        identifyApplicationError(this, this.kind);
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

// What the CLI needs to find its own login and config. The backend's own
// environment (database, provider and storage secrets) is never passed on, and
// neither is ANTHROPIC_API_KEY: the point is the user's CLI login. The SDK
// replaces the subprocess environment with `env`, it does not merge it.
const CLI_ENV_NAMES = [
    "PATH",
    "Path",
    "PATHEXT",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "SystemRoot",
    "SYSTEMROOT",
    "ComSpec",
    "LANG",
    "LC_ALL",
    "XDG_CONFIG_HOME",
    "CLAUDE_CONFIG_DIR",
];

function cliEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
        if (
            value !== undefined &&
            (CLI_ENV_NAMES.includes(name) || name.startsWith("CLAUDE_CODE_"))
        ) {
            env[name] = value;
        }
    }
    return env;
}

async function loadSdk() {
    try {
        return await import("@anthropic-ai/claude-agent-sdk");
    } catch (error) {
        throw new ClaudeCliError("not_installed", { cause: error });
    }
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
                env: cliEnv(),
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
