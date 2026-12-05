// Agent-Reach (github.com/Panniantong/Agent-Reach): a local, read-only CLI that
// reads platforms a normal fetch cannot (YouTube transcripts, Reddit, X, ...).
// It is used only when it is installed, only for those hosts, and a failure of
// any kind means "not readable here": the page reader then fetches the page
// itself. Only `agent-reach read <url>` is ever run.
//
// Its stdout is one JSON object: { ok, channel, action, backend, items: [{
// title, url, author, published_at, text }], meta, error }.

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import { cliEnv } from "../llm/cli/cliEnv";
import { killTree, resolveExecutable } from "../llm/cli/spawnUtil";
import { safeError } from "../safeError";
import type { WebPage } from "./types";

// A fixed list is enough: these are the hosts a plain fetch reads badly.
const AGENT_REACH_HOSTS = [
    "youtube.com",
    "youtu.be",
    "reddit.com",
    "x.com",
    "twitter.com",
    "bilibili.com",
    "xiaohongshu.com",
    "linkedin.com",
    "github.com",
] as const;

const TIMEOUT_MS = 60_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_CHARS = 2 * 1024 * 1024;

/** Whether Agent-Reach reads this URL better than a plain fetch does. */
export function agentReachHandles(url: string): boolean {
    let host: string;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        host = parsed.hostname.toLowerCase();
    } catch {
        return false;
    }
    return AGENT_REACH_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function parsePage(stdout: string, url: string): WebPage | null {
    let json: unknown;
    try {
        // A leading byte-order mark is not part of the JSON.
        json = JSON.parse(stdout.charCodeAt(0) === 0xfeff ? stdout.slice(1) : stdout);
    } catch {
        return null;
    }
    const result = json as { ok?: unknown; items?: unknown } | null;
    if (!result || result.ok !== true || !Array.isArray(result.items)) return null;
    const item = result.items[0] as { title?: unknown; text?: unknown } | undefined;
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!text) return null;
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    let cut = text.slice(0, MAX_TEXT_CHARS);
    // Do not end on half of a surrogate pair.
    const last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
    return { url, title: title || null, text: cut };
}

/**
 * The page as Agent-Reach reads it, or null when it is not installed or could
 * not read it. The caller has already checked that the URL is a public one.
 */
export async function readWithAgentReach(
    url: string,
    signal: AbortSignal | undefined,
): Promise<WebPage | null> {
    if (!/^https?:\/\//i.test(url) || signal?.aborted) return null;
    const env = cliEnv();
    // A .cmd or .bat shim would need cmd.exe; Agent-Reach installs a real
    // executable, so a shim is passed over and later PATH entries are searched.
    const executable = resolveExecutable(
        "agent-reach",
        env,
        (candidate) => !/\.(?:cmd|bat)$/i.test(candidate),
    );
    if (!executable) return null;

    return new Promise<WebPage | null>((resolve) => {
        let settled = false;
        let stdout = "";
        let size = 0;
        let child: ReturnType<typeof spawn> | undefined;
        let exited = false;
        const timer = setTimeout(() => stop(null), TIMEOUT_MS);
        const stop = (page: WebPage | null, cause?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            if (cause !== undefined) console.error("Agent-Reach could not read a page", safeError(cause));
            resolve(page);
            // Not after it has exited: its process group id may be reused.
            if (child && page === null && !exited) killTree(child);
        };
        function onAbort() {
            stop(null);
        }
        signal?.addEventListener("abort", onAbort, { once: true });

        try {
            child = spawn(executable, ["read", url], {
                cwd: tmpdir(),
                env,
                stdio: ["ignore", "pipe", "ignore"],
                windowsHide: true,
                detached: process.platform !== "win32",
            });
        } catch (error) {
            stop(null, error);
            return;
        }
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
            size += Buffer.byteLength(chunk);
            if (size > MAX_STDOUT_BYTES) {
                stop(null, new Error("Agent-Reach output too large"));
                return;
            }
            stdout += chunk;
        });
        child.on("error", (error) => stop(null, error));
        child.on("close", (code: number | null) => {
            exited = true;
            if (code !== 0) stop(null, new Error(`Agent-Reach exited with code ${code}`));
            else stop(parsePage(stdout, url), undefined);
        });
    });
}
