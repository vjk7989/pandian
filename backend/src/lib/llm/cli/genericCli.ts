// Text-only model backend for local coding CLIs run headlessly: the prompt goes
// on stdin, stdout is the answer. Nothing user-controlled is ever in argv, and
// the CLI runs in the temp directory with only the allowlisted environment.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { reportError } from "../../observability/sentry";
import { safeError } from "../../safeError";
import type {
    CompleteProviderParams,
    StreamCallbacks,
    StreamChatParams,
    StreamChatResult,
} from "../types";
import { cliEnv } from "./cliEnv";
import { CliModelError, type CliFailure, type CliName } from "./cliErrors";
import { claudeCliPrompt } from "./claudeAgent";

type GenericCliName = Exclude<CliName, "claude">;

// Fixed command and arguments per CLI. The model is the CLI's own default.
// codex: flags verified locally against codex-cli 0.147.0 (`codex exec --help`):
//   `exec` is non-interactive (no approval prompts), `--sandbox read-only`
//   blocks writes, `--skip-git-repo-check` allows the temp cwd, `--ephemeral`
//   keeps no session files, `--color never` gives plain text, and the final
//   `-` reads the instructions from stdin. The answer is the final message on
//   stdout; progress goes to stderr.
// gemini, agy: from their documentation, not verified locally (not installed
//   here). `-p` is headless mode and piped stdin is added to the prompt; with
//   no yolo/approval flag a tool that needs approval is not run.
const CLIS: Record<GenericCliName, { command: string; args: readonly string[] }> = {
    codex: {
        command: "codex",
        args: [
            "exec",
            "--sandbox",
            "read-only",
            "--skip-git-repo-check",
            "--ephemeral",
            "--color",
            "never",
            "-",
        ],
    },
    gemini: {
        command: "gemini",
        args: ["-p", "Answer the conversation provided on stdin."],
    },
    agy: {
        command: "agy",
        args: ["-p", "Answer the conversation provided on stdin."],
    },
};

const STDERR_CAP = 16_384;
// Only the end of stderr says why the CLI stopped; codex writes progress first.
const CLASSIFY_TAIL = 2_048;

const isFile = (candidate: string): boolean => {
    try {
        return statSync(candidate).isFile();
    } catch {
        return false;
    }
};

/**
 * The absolute path of `command` on PATH (with PATHEXT on Windows), or null.
 * Empty and relative entries are skipped: a bare or relative name would be
 * searched in the spawn cwd, the shared temp directory.
 */
function resolveExecutable(command: string, env: Record<string, string>): string | null {
    const windows = process.platform === "win32";
    const dirs = (env.PATH ?? (windows ? env.Path : undefined) ?? "")
        .split(path.delimiter)
        .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
        .filter((dir) => dir && path.isAbsolute(dir));
    const exts = windows
        ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
              .split(";")
              .filter(Boolean)
              .map((ext) => ext.toLowerCase())
        : [""];
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, command + ext);
            if (isFile(candidate)) return candidate;
        }
    }
    return null;
}

/** File and argv to spawn. A .cmd/.bat shim runs through cmd.exe with only fixed args. */
function spawnTarget(
    cli: GenericCliName,
    env: Record<string, string>,
): { file: string; argv: string[]; verbatim: boolean } {
    const { command, args } = CLIS[cli];
    const resolved = resolveExecutable(command, env);
    if (!resolved) throw new CliModelError(cli, "not_installed");
    if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(resolved)) {
        // cmd.exe expands %VAR% even inside quotes, and there is no escape for it.
        if (resolved.includes("%")) throw new CliModelError(cli, "failed");
        const quoted = [resolved, ...args].map((part) => `"${part}"`).join(" ");
        const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
        return {
            file: env.ComSpec || env.COMSPEC || `${root}\\System32\\cmd.exe`,
            argv: ["/d", "/s", "/c", `"${quoted}"`],
            verbatim: true,
        };
    }
    return { file: resolved, argv: [...args], verbatim: false };
}

function classify(exitCode: number | null, stderr: string, prompt: string): CliFailure {
    if (exitCode === 127 || exitCode === 9009) return "not_installed";
    // codex echoes the prompt on stderr; the user's own words must not classify.
    const tail = (prompt ? stderr.split(prompt).join("") : stderr).slice(-CLASSIFY_TAIL);
    if (/not logged in|log ?in|sign ?in|authenticat|unauthori[sz]ed|api key|\b401\b/i.test(tail)) {
        return "not_logged_in";
    }
    if (/rate.?limit|usage limit|quota|\b429\b/i.test(tail)) return "rate_limited";
    return "failed";
}

function killTree(child: ReturnType<typeof spawn>): void {
    const pid = child.pid;
    if (pid === undefined) return;
    try {
        if (process.platform === "win32") {
            spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
            }).on("error", () => undefined);
            return;
        }
        process.kill(-pid, "SIGKILL");
    } catch {
        try {
            child.kill("SIGKILL");
        } catch {
            // Already gone.
        }
    }
}

type RunParams = {
    cli: GenericCliName;
    prompt: string;
    abortSignal?: AbortSignal;
    callbacks?: StreamCallbacks;
};

function run(params: RunParams): Promise<string> {
    const { cli, prompt, abortSignal, callbacks } = params;
    return new Promise<string>((resolve, reject) => {
        if (abortSignal?.aborted) {
            reject(abortSignal.reason ?? new DOMException("Aborted", "AbortError"));
            return;
        }
        let text = "";
        let stderr = "";
        let settled = false;
        let child: ReturnType<typeof spawn> | undefined;
        const finish = (done: () => void) => {
            if (settled) return;
            settled = true;
            abortSignal?.removeEventListener("abort", onAbort);
            done();
        };
        const fail = (code: CliFailure, cause: unknown) =>
            finish(() => {
                const error = new CliModelError(cli, code, { cause });
                console.error("CLI model failed", cli, code, safeError(cause));
                reportError(error, { tags: { component: "cli-model" }, level: "warning" });
                reject(error);
            });
        // Settle first, so a failing kill can never leave the call hanging.
        function onAbort() {
            finish(() => reject(abortSignal?.reason ?? new DOMException("Aborted", "AbortError")));
            if (child) killTree(child);
        }

        try {
            const env = cliEnv(cli);
            const target = spawnTarget(cli, env);
            child = spawn(target.file, target.argv, {
                cwd: tmpdir(),
                env,
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true,
                windowsVerbatimArguments: target.verbatim,
                detached: process.platform !== "win32",
            });
        } catch (error) {
            const code =
                error instanceof CliModelError
                    ? error.code
                    : (error as NodeJS.ErrnoException | null)?.code === "ENOENT"
                      ? "not_installed"
                      : "failed";
            fail(code, error);
            return;
        }
        const proc = child;
        abortSignal?.addEventListener("abort", onAbort, { once: true });

        proc.stdout?.setEncoding("utf8");
        proc.stdout?.on("data", (chunk: string) => {
            if (settled || !chunk) return;
            text += chunk;
            callbacks?.onActivity?.();
            callbacks?.onContentDelta?.(chunk);
        });
        proc.stderr?.setEncoding("utf8");
        proc.stderr?.on("data", (chunk: string) => {
            // Kept only to classify the failure (from its end); never shown or logged.
            stderr = (stderr + chunk).slice(-STDERR_CAP);
        });
        proc.stdin?.on("error", () => undefined);
        proc.on("error", (error: NodeJS.ErrnoException) =>
            fail(error.code === "ENOENT" ? "not_installed" : "failed", error),
        );
        proc.on("close", (exitCode: number | null) => {
            if (exitCode !== 0) {
                fail(
                    classify(exitCode, stderr, prompt),
                    new Error(`${cli} CLI exited with code ${exitCode}`),
                );
            } else if (text.trim()) {
                finish(() => resolve(text));
            } else {
                fail("failed", new Error(`${cli} CLI answered nothing`));
            }
        });
        proc.stdin?.end(prompt);
    });
}

export async function streamGenericCli(
    cli: GenericCliName,
    params: StreamChatParams,
): Promise<StreamChatResult> {
    const prompt = claudeCliPrompt(params.messages);
    const fullText = await run({
        cli,
        prompt: params.systemPrompt ? `${params.systemPrompt}\n\n${prompt}` : prompt,
        abortSignal: params.abortSignal,
        callbacks: params.callbacks,
    });
    return { fullText };
}

export function completeGenericCli(
    cli: GenericCliName,
    params: CompleteProviderParams,
): Promise<string> {
    return run({
        cli,
        prompt: params.systemPrompt ? `${params.systemPrompt}\n\n${params.user}` : params.user,
        abortSignal: params.abortSignal,
    });
}
