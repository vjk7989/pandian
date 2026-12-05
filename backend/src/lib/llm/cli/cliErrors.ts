import { identifyApplicationError } from "../../observability/sentryPrivacy";
import { UserFacingError } from "../../userFacingError";

export type CliFailure = "not_installed" | "not_logged_in" | "rate_limited" | "failed";

export type CliName = "claude" | "codex" | "gemini" | "agy";

const MESSAGES: Record<CliName, Record<CliFailure, string>> = {
    claude: {
        not_installed:
            "Claude Code is not installed on this computer. Install it, sign in with `claude`, then try again.",
        not_logged_in:
            "Claude Code is not signed in. Run `claude` in a terminal to log in, then try again.",
        rate_limited:
            "Your Claude Code plan has hit its usage limit. Wait a while, then try again.",
        failed: "Claude Code could not answer. Try again.",
    },
    codex: {
        not_installed: "Codex CLI is not installed or not on PATH.",
        not_logged_in: "Codex CLI is not signed in. Run `codex login` in a terminal, then try again.",
        rate_limited: "Your Codex usage limit has been reached. Wait a while, then try again.",
        failed: "Codex CLI could not answer. Try again.",
    },
    gemini: {
        not_installed: "Gemini CLI is not installed or not on PATH.",
        not_logged_in: "Gemini CLI is not signed in. Run `gemini` in a terminal to sign in, then try again.",
        rate_limited: "Your Gemini usage limit has been reached. Wait a while, then try again.",
        failed: "Gemini CLI could not answer. Try again.",
    },
    agy: {
        not_installed: "Antigravity CLI (agy) is not installed or not on PATH.",
        not_logged_in: "Antigravity CLI is not signed in. Run `agy` in a terminal to sign in, then try again.",
        rate_limited: "Your Antigravity usage limit has been reached. Wait a while, then try again.",
        failed: "Antigravity CLI could not answer. Try again.",
    },
};

/** A local CLI model failed; the message is fixed text, never the CLI's own output. */
export class CliModelError extends UserFacingError {
    readonly kind: string;

    constructor(
        readonly cli: CliName,
        readonly code: CliFailure,
        options?: ErrorOptions,
    ) {
        super(MESSAGES[cli][code], options);
        this.name = "CliModelError";
        this.kind = `llm.${cli}_cli_${code}`;
        identifyApplicationError(this, this.kind);
    }
}
