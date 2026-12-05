// Edge cases for the generic local-CLI backend (ADR-9, M2): codex, gemini and
// agy. child_process and fs are always mocked: these tests never spawn a real
// CLI. Windows cases run on any host: node:path is switched to path.win32 for
// them, so PATH splitting and joining behave as they do on Windows.
//

import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({
    spawn: vi.fn((..._args: unknown[]): unknown => undefined),
    existsSync: vi.fn((_p: unknown) => false),
    // Lower-cased paths that exist but are directories.
    directories: new Set<string>(),
}));
vi.mock("node:child_process", () => ({ spawn: proc.spawn }));
vi.mock("node:fs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:fs")>()),
    statSync: (p: unknown) => {
        if (!proc.existsSync(p)) throw new Error("ENOENT");
        return { isFile: () => !proc.directories.has(String(p).toLowerCase()) };
    },
}));

const host = vi.hoisted(() => ({ win32Path: false }));
vi.mock("node:path", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:path")>();
    const proxy = new Proxy(actual, {
        get: (_target, key) => Reflect.get(host.win32Path ? actual.win32 : actual.posix, key),
    });
    return { ...actual, default: proxy };
});

const sentry = vi.hoisted(() => ({ reportError: vi.fn((..._args: unknown[]): string | null => null) }));
vi.mock("../../observability/sentry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../observability/sentry")>()),
    reportError: sentry.reportError,
}));

import { UserFacingError } from "../../userFacingError";
import { ClaudeCliError } from "./claudeAgent";
import { CliModelError } from "./cliErrors";
import { completeGenericCli, streamGenericCli } from "./genericCli";

class FakeChild extends EventEmitter {
    pid: number | undefined = 4242;
    stdout = new PassThrough();
    stderr = new PassThrough();
    stdin = new PassThrough();
    stdinData = "";
    kill = vi.fn((_signal?: string) => true);
    constructor() {
        super();
        this.stdin.on("data", (d) => (this.stdinData += String(d)));
    }
    finish(code: number | null, signal: string | null = null) {
        this.stdout.end();
        this.stderr.end();
        setImmediate(() => this.emit("close", code, signal));
    }
}

let child: FakeChild;
const SECRET = "SECRET-user-question";
const base = {
    model: "cli/codex",
    systemPrompt: "",
    messages: [{ role: "user" as const, content: `${SECRET} & calc ^ %PATH% "quoted"` }],
};
const tick = () => new Promise((r) => setImmediate(r));
const CODEX_ARGS = ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--color", "never", "-"];

beforeEach(() => {
    child = new FakeChild();
    proc.spawn.mockReset().mockImplementation(() => child);
    proc.existsSync.mockReset().mockReturnValue(false);
    proc.directories.clear();
    sentry.reportError.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    host.win32Path = false;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const onPlatform = (value: NodeJS.Platform) => {
    host.win32Path = value === "win32";
    vi.spyOn(process, "platform", "get").mockReturnValue(value);
    if (value !== "win32") {
        // Every CLI is found in an absolute PATH entry.
        vi.stubEnv("PATH", "/usr/bin");
        proc.existsSync.mockReturnValue(true);
    }
};

/** Windows with the given PATH; `files` are the paths that exist. */
function windows(pathValue: string, files: string[], pathext?: string | undefined) {
    onPlatform("win32");
    vi.stubEnv("PATH", pathValue);
    vi.stubEnv("PATHEXT", pathext);
    vi.stubEnv("ComSpec", "C:\\Windows\\System32\\cmd.exe");
    const lower = files.map((f) => f.toLowerCase());
    proc.existsSync.mockImplementation((p: unknown) => lower.includes(String(p).toLowerCase()));
}

async function runToExit(cli: "codex" | "gemini" | "agy" = "codex", stdout = "ok") {
    const done = streamGenericCli(cli, base);
    done.catch(() => undefined); // a rejection is re-thrown by `await done` below
    await tick();
    child.stdout.write(stdout);
    child.finish(0);
    await done;
    return proc.spawn.mock.calls[0]! as [string, string[], Record<string, unknown>];
}

async function failWith(stderr: string | string[], code: number | null, signal: string | null = null) {
    const done = streamGenericCli("codex", base).catch((e: unknown) => e);
    await tick();
    for (const chunk of typeof stderr === "string" ? [stderr] : stderr) {
        if (chunk) child.stderr.write(chunk);
        await tick();
    }
    child.finish(code, signal);
    return (await done) as CliModelError;
}

describe("Windows PATH resolution", () => {
    it("skips empty PATH segments and finds a CLI in a directory with spaces", async () => {
        windows("C:\\Windows;;C:\\Program Files\\nodejs;", ["C:\\Program Files\\nodejs\\codex.exe"], ".COM;.EXE;.BAT;.CMD");
        const [file, argv] = await runToExit();
        expect(file).toBe("C:\\Program Files\\nodejs\\codex.exe");
        expect(argv).toEqual(CODEX_ARGS);
        // An empty segment must never become a bare, cwd-relative candidate.
        for (const [p] of proc.existsSync.mock.calls) expect(String(p)).toMatch(/^C:\\/);
    });

    it.each([
        ["lower-case", ".com;.exe;.bat;.cmd"],
        ["upper-case", ".COM;.EXE;.BAT;.CMD"],
    ])("accepts a %s PATHEXT", async (_label, pathext) => {
        windows("C:\\bin", ["C:\\bin\\codex.exe"], pathext);
        const [file] = await runToExit();
        expect(file.toLowerCase()).toBe("c:\\bin\\codex.exe");
    });

    it("falls back to .COM;.EXE;.BAT;.CMD, in that order, when PATHEXT is missing", async () => {
        windows("C:\\bin", ["C:\\bin\\codex.cmd"], undefined);
        await runToExit();
        expect(proc.existsSync.mock.calls.map(([p]) => String(p).toLowerCase())).toEqual([
            "c:\\bin\\codex.com",
            "c:\\bin\\codex.exe",
            "c:\\bin\\codex.bat",
            "c:\\bin\\codex.cmd",
        ]);
    });

    it("prefers codex.exe over codex.cmd in the same directory (PATHEXT order, as Windows does)", async () => {
        windows("C:\\npm", ["C:\\npm\\codex.cmd", "C:\\npm\\codex.exe"], ".COM;.EXE;.BAT;.CMD");
        const [file, , options] = await runToExit();
        expect(file.toLowerCase()).toBe("c:\\npm\\codex.exe");
        expect(options.windowsVerbatimArguments).toBe(false);
    });

    it("an earlier PATH directory wins over a better extension later on PATH", async () => {
        windows("C:\\first;C:\\second", ["C:\\first\\codex.cmd", "C:\\second\\codex.exe"], ".COM;.EXE;.BAT;.CMD");
        const [file, argv] = await runToExit();
        expect(file).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(argv[3]!.toLowerCase()).toContain("c:\\first\\codex.cmd");
    });

    it("reads the Windows-cased `Path` variable", async () => {
        onPlatform("win32");
        vi.stubEnv("PATH", undefined);
        vi.stubEnv("Path", "C:\\tools");
        proc.existsSync.mockImplementation((p: unknown) => String(p).toLowerCase() === "c:\\tools\\gemini.exe");
        const [file] = await runToExit("gemini");
        expect(file.toLowerCase()).toBe("c:\\tools\\gemini.exe");
    });

    it("reports not_installed with an empty PATH, without spawning", async () => {
        windows("", []);
        const error = (await streamGenericCli("gemini", base).catch((e: unknown) => e)) as CliModelError;
        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe("not_installed");
        expect(error.message).toBe("Gemini CLI is not installed or not on PATH.");
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("skips a PATH entry that is a directory named like the CLI", async () => {
        windows("C:\\shadow;C:\\real", ["C:\\shadow\\codex.exe", "C:\\real\\codex.exe"], ".EXE");
        proc.directories.add("c:\\shadow\\codex.exe");
        const [file] = await runToExit();
        expect(file.toLowerCase()).toBe("c:\\real\\codex.exe");
    });

    it("resolves a CLI in a quoted PATH entry", async () => {
        windows('"C:\\Program Files\\npm"', ["C:\\Program Files\\npm\\codex.cmd"], ".EXE;.CMD");
        const [, argv] = await runToExit();
        expect(argv[3]).toContain("C:\\Program Files\\npm\\codex.cmd");
    });

    it("ignores a relative PATH entry", async () => {
        windows(".;C:\\bin", ["codex.exe", "C:\\bin\\codex.exe"], ".EXE");
        const [file] = await runToExit();
        expect(file).toBe("C:\\bin\\codex.exe");
    });
});

describe("cmd.exe quoting of a .cmd/.bat shim", () => {
    const quotedArgs = CODEX_ARGS.map((a) => `"${a}"`).join(" ");

    it("keeps & and spaces in the shim path inside quotes; argv holds no user data", async () => {
        const shim = "C:\\Program Files\\x&calc\\codex.cmd";
        windows("C:\\Program Files\\x&calc", [shim], ".EXE;.CMD");
        const [file, argv, options] = await runToExit();
        expect(file).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(argv).toEqual(["/d", "/s", "/c", `""${shim}" ${quotedArgs}"`]);
        expect(options.windowsVerbatimArguments).toBe(true);
        expect(options.shell).toBeUndefined();
        expect(JSON.stringify(argv)).not.toContain(SECRET);
        expect(child.stdinData).toContain(SECRET);
        // /s strips only the outer pair; every & must then sit inside a quoted span.
        const inner = argv[3]!.slice(1, -1);
        const amp = inner.indexOf("&");
        expect(inner.slice(0, amp).split('"').length % 2).toBe(0);
    });

    it("keeps ^ in the shim path inside quotes", async () => {
        const shim = "C:\\a^b (x86)\\codex.bat";
        windows("C:\\a^b (x86)", [shim], ".BAT");
        const [, argv] = await runToExit();
        expect(argv[3]).toBe(`""${shim}" ${quotedArgs}"`);
    });

    it("runs an upper-case .BAT shim through cmd.exe too", async () => {
        windows("C:\\b", ["C:\\b\\agy.BAT"], ".BAT");
        const [file, argv] = await runToExit("agy");
        expect(file).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(argv.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    });

    it("refuses a shim path containing % without calling cmd.exe", async () => {
        const shim = "C:\\odd%ComSpec%dir\\codex.cmd";
        windows("C:\\odd%ComSpec%dir", [shim], ".CMD");
        const error = (await streamGenericCli("codex", base).catch((e: unknown) => e)) as CliModelError;
        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe("failed");
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("falls back to an absolute cmd.exe under SystemRoot when ComSpec is unset", async () => {
        windows("C:\\npm", ["C:\\npm\\codex.cmd"], ".CMD");
        vi.stubEnv("ComSpec", undefined);
        vi.stubEnv("COMSPEC", undefined);
        vi.stubEnv("SystemRoot", "C:\\Windows");
        vi.stubEnv("SYSTEMROOT", undefined);
        const [file] = await runToExit();
        expect(file).toBe("C:\\Windows\\System32\\cmd.exe");
    });
});

describe("POSIX spawn", () => {
    it("spawns an absolute path, never a bare name searched in the temp cwd", async () => {
        onPlatform("linux");
        vi.stubEnv("PATH", "/usr/bin::/bin");
        const [file, , options] = await runToExit();
        expect(options.cwd).toBe(tmpdir());
        expect(file.startsWith("/")).toBe(true);
    });

    it("starts the CLI in its own process group so abort can kill the tree", async () => {
        onPlatform("linux");
        const [, , options] = await runToExit();
        expect(options.detached).toBe(true);
        expect(options.stdio).toEqual(["pipe", "pipe", "pipe"]);
    });
});

describe("environment allowlist", () => {
    const PLANTED = ["SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"];
    const value = (env: Record<string, unknown>, name: string) =>
        Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

    it.each(["codex", "gemini", "agy"] as const)("%s gets its own variables and no planted secrets", async (cli) => {
        onPlatform("linux");
        vi.stubEnv("CODEX_HOME", "/home/me/.codex");
        vi.stubEnv("COMSPEC", "C:\\Windows\\System32\\cmd.exe");
        vi.stubEnv("HTTPS_PROXY", "http://proxy:3128");
        for (const name of PLANTED) vi.stubEnv(name, `planted-${name}`);
        const [, , options] = await runToExit(cli);
        const env = options.env as Record<string, string>;
        expect(value(env, "CODEX_HOME")).toBe(cli === "codex" ? "/home/me/.codex" : undefined);
        expect(value(env, "COMSPEC")).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(value(env, "HTTPS_PROXY")).toBe("http://proxy:3128");
        // Gemini's own key is the one provider key that CLI may use.
        expect(value(env, "GEMINI_API_KEY")).toBe(cli === "gemini" ? "planted-GEMINI_API_KEY" : undefined);
        expect(JSON.stringify(env).replace("planted-GEMINI_API_KEY", "")).not.toContain("planted-");
    });

    it("forwards GEMINI_API_KEY to the Gemini CLI only", async () => {
        onPlatform("linux");
        vi.stubEnv("GEMINI_API_KEY", "user-key");
        const [, , gemini] = await runToExit("gemini");
        expect(gemini.env).toHaveProperty("GEMINI_API_KEY", "user-key");
        child = new FakeChild();
        proc.spawn.mockReset().mockImplementation(() => child);
        const [, , agy] = await runToExit("agy");
        expect(agy.env).not.toHaveProperty("GEMINI_API_KEY");
    });

    it("keeps CLAUDE_CODE_* variables from non-Claude CLIs", async () => {
        onPlatform("linux");
        vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "claude-token");
        const [, , options] = await runToExit("codex");
        expect(options.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    });
});

describe("stdout", () => {
    beforeEach(() => onPlatform("linux"));

    it("does not produce replacement characters when a multibyte character is split across chunks", async () => {
        const answer = "धारा 420 — ₹5,000 जुर्माना";
        const bytes = Buffer.from(answer, "utf8");
        const deltas: string[] = [];
        const done = streamGenericCli("codex", { ...base, callbacks: { onContentDelta: (t) => deltas.push(t) } });
        await tick();
        // One byte per write: every multibyte character is split.
        for (const byte of bytes) {
            child.stdout.write(Buffer.from([byte]));
            await tick();
        }
        child.finish(0);
        const { fullText } = await done;
        expect(fullText).toBe(answer);
        expect(fullText).not.toContain("\uFFFD");
        expect(deltas.join("")).toBe(answer);
        expect(deltas.some((d) => d.includes("\uFFFD"))).toBe(false);
    });

    it("streams a large answer completely and in order", async () => {
        const chunks = Array.from({ length: 256 }, (_v, i) => `<${i}>`.padEnd(8192, String(i % 10)));
        const deltas: string[] = [];
        const onActivity = vi.fn();
        const done = streamGenericCli("codex", { ...base, callbacks: { onContentDelta: (t) => deltas.push(t), onActivity } });
        await tick();
        for (const c of chunks) child.stdout.write(c);
        child.finish(0);
        const { fullText } = await done;
        expect(fullText).toBe(chunks.join(""));
        expect(fullText.length).toBe(256 * 8192);
        expect(deltas.join("")).toBe(fullText);
        expect(onActivity).toHaveBeenCalledTimes(deltas.length);
    });

    it("completeGenericCli returns the whole answer and has no stream callbacks", async () => {
        const done = completeGenericCli("agy", { model: "cli/agy", user: "q", systemPrompt: "sys" });
        await tick();
        child.stdout.write("a");
        child.stdout.write("b");
        child.finish(0);
        await expect(done).resolves.toBe("ab");
        expect(child.stdinData).toBe("sys\n\nq");
    });

    it("rejects with `failed` when the CLI exits 0 with empty stdout", async () => {
        const done = streamGenericCli("codex", base).catch((e: unknown) => e);
        await tick();
        child.finish(0);
        const error = (await done) as CliModelError;
        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe("failed");
    });

});

describe("stderr and failure mapping", () => {
    beforeEach(() => onPlatform("linux"));
    const RAW = "RAW-STDERR C:\\Users\\me token=abc";

    it("never puts stderr larger than the 16KB cap into the error, log or report", async () => {
        const error = await failWith(`${RAW}\n`.repeat(2000), 1);
        expect(error.code).toBe("failed");
        expect(error.message).toBe("Codex CLI could not answer. Try again.");
        const seen = JSON.stringify([
            error.message,
            String((error as Error & { cause?: unknown }).cause),
            (console.error as unknown as ReturnType<typeof vi.fn>).mock.calls,
            sentry.reportError.mock.calls.map(([e, ctx]) => [String(e), ctx]),
        ]);
        expect(seen).not.toContain("RAW-STDERR");
        expect(sentry.reportError).toHaveBeenCalledTimes(1);
    });

    it("classifies a login error that arrives after 16KB of stderr progress", async () => {
        const error = await failWith(["progress line\n".repeat(1500), "Error: not logged in"], 1);
        expect(error.code).toBe("not_logged_in");
    });

    it("does not classify the echoed user prompt as a login failure", async () => {
        const question = "How do I sign in to the court portal with my API key?";
        const done = streamGenericCli("codex", {
            ...base,
            messages: [{ role: "user", content: question }],
        }).catch((e: unknown) => e);
        await tick();
        child.stderr.write(`user\n${question}\n`);
        await tick();
        child.finish(1);
        expect(((await done) as CliModelError).code).toBe("failed");
    });

    it.each([
        ["429 Too Many Requests", "rate_limited", "Your Codex usage limit has been reached. Wait a while, then try again."],
        ["You've hit your usage limit", "rate_limited", "Your Codex usage limit has been reached. Wait a while, then try again."],
        ["Error: 401 Unauthorized", "not_logged_in", "Codex CLI is not signed in. Run `codex login` in a terminal, then try again."],
    ] as const)("maps %j to %s with a fixed message", async (stderr, code, message) => {
        const error = await failWith(stderr, 1);
        expect(error.code).toBe(code);
        expect(error.message).toBe(message);
        expect(error.kind).toBe(`llm.codex_cli_${code}`);
    });

    it("maps cmd.exe's 9009 (command not recognised) to not_installed", async () => {
        const error = await failWith("'codex' is not recognized", 9009);
        expect(error.code).toBe("not_installed");
    });

    it("maps an exit by signal (code null) to failed", async () => {
        const error = await failWith("", null, "SIGTERM");
        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe("failed");
    });

    it("maps an 'error' event after spawn to failed and ignores the later close", async () => {
        const done = streamGenericCli("codex", base).catch((e: unknown) => e);
        await tick();
        child.emit("error", Object.assign(new Error("spawn EACCES RAW-STDERR"), { code: "EACCES" }));
        child.finish(0);
        await tick();
        const error = (await done) as CliModelError;
        expect(error.code).toBe("failed");
        expect(error.message).not.toContain("RAW-STDERR");
        expect(sentry.reportError).toHaveBeenCalledTimes(1);
    });

    it("tolerates stdin EPIPE when the CLI exits before reading, then uses the exit code", async () => {
        const done = streamGenericCli("codex", base).catch((e: unknown) => e);
        await tick();
        child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
        child.finish(2);
        const error = (await done) as CliModelError;
        expect(error.code).toBe("failed");
    });

    it("still resolves after a stdin EPIPE when the CLI exits 0 with an answer", async () => {
        const done = streamGenericCli("codex", base);
        await tick();
        child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
        child.stdout.write("answer");
        child.finish(0);
        await expect(done).resolves.toEqual({ fullText: "answer" });
    });

    it("maps a synchronous spawn throw to a CliModelError", async () => {
        proc.spawn.mockImplementation(() => {
            throw Object.assign(new Error("spawn EINVAL C:\\Users\\me"), { code: "EINVAL" });
        });
        const error = await streamGenericCli("codex", base).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CliModelError);
    });
});

describe("abort", () => {
    it("rejects with the exact abort reason and does not touch PATH or spawn when already aborted", async () => {
        onPlatform("win32");
        const reason = new Error("user stopped");
        const controller = new AbortController();
        controller.abort(reason);
        await expect(streamGenericCli("codex", { ...base, abortSignal: controller.signal })).rejects.toBe(reason);
        expect(proc.spawn).not.toHaveBeenCalled();
        expect(proc.existsSync).not.toHaveBeenCalled();
    });

    it("does not kill when the child never got a pid (spawn pending/failed), but still rejects", async () => {
        onPlatform("linux");
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        child.pid = undefined;
        const controller = new AbortController();
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal }).catch((e: unknown) => e);
        await tick();
        controller.abort(new DOMException("Stopped", "AbortError"));
        expect(((await done) as Error).name).toBe("AbortError");
        expect(kill).not.toHaveBeenCalled();
        expect(child.kill).not.toHaveBeenCalled();
    });

    it("does not kill after the CLI has exited", async () => {
        onPlatform("linux");
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const controller = new AbortController();
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal });
        await tick();
        child.stdout.write("done");
        child.finish(0);
        await expect(done).resolves.toEqual({ fullText: "done" });
        controller.abort();
        expect(kill).not.toHaveBeenCalled();
        expect(child.kill).not.toHaveBeenCalled();
    });

    it("kills once on a double abort and keeps the first reason", async () => {
        onPlatform("linux");
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const controller = new AbortController();
        const first = new Error("first");
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal }).catch((e: unknown) => e);
        await tick();
        controller.abort(first);
        controller.abort(new Error("second"));
        expect(await done).toBe(first);
        expect(kill).toHaveBeenCalledTimes(1);
    });

    it("falls back to child.kill when the process group is already gone", async () => {
        onPlatform("linux");
        vi.spyOn(process, "kill").mockImplementation(() => {
            throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
        });
        const controller = new AbortController();
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal }).catch((e: unknown) => e);
        await tick();
        controller.abort();
        await done;
        expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    });

    it("swallows a failing taskkill and still rejects with the abort reason", async () => {
        windows("C:\\bin", ["C:\\bin\\codex.exe"], ".EXE");
        const taskkill = new EventEmitter();
        proc.spawn.mockImplementation((file: unknown) => (file === "taskkill" ? taskkill : child));
        const controller = new AbortController();
        const reason = new DOMException("Stopped", "AbortError");
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal }).catch((e: unknown) => e);
        await tick();
        controller.abort(reason);
        taskkill.emit("error", Object.assign(new Error("spawn taskkill ENOENT"), { code: "ENOENT" }));
        expect(await done).toBe(reason);
        expect(proc.spawn).toHaveBeenLastCalledWith("taskkill", ["/pid", "4242", "/T", "/F"], expect.any(Object));
    });

    it("forwards nothing and does not resolve when output and a clean exit follow the abort", async () => {
        onPlatform("linux");
        vi.spyOn(process, "kill").mockImplementation(() => true);
        const deltas: string[] = [];
        const controller = new AbortController();
        const done = streamGenericCli("codex", {
            ...base,
            abortSignal: controller.signal,
            callbacks: { onContentDelta: (t) => deltas.push(t) },
        }).then(
            () => "resolved",
            () => "rejected",
        );
        await tick();
        controller.abort();
        child.stdout.write("late");
        child.finish(0);
        await tick();
        expect(await done).toBe("rejected");
        expect(deltas).toEqual([]);
        expect(sentry.reportError).not.toHaveBeenCalled();
    });
});

describe("ClaudeCliError (unchanged behaviour, now a CliModelError)", () => {
    // The messages as they were before M2 (claudeAgent.ts at 3df15033).
    const BEFORE = {
        not_installed:
            "Claude Code is not installed on this computer. Install it, sign in with `claude`, then try again.",
        not_logged_in: "Claude Code is not signed in. Run `claude` in a terminal to log in, then try again.",
        rate_limited: "Your Claude Code plan has hit its usage limit. Wait a while, then try again.",
        failed: "Claude Code could not answer. Try again.",
    } as const;

    it.each(Object.entries(BEFORE))("%s keeps its message, kind and name", (code, message) => {
        const cause = new Error("raw");
        const error = new ClaudeCliError(code as keyof typeof BEFORE, { cause });
        expect(error).toBeInstanceOf(ClaudeCliError);
        expect(error).toBeInstanceOf(CliModelError);
        expect(error).toBeInstanceOf(UserFacingError);
        expect(error.message).toBe(message);
        expect(error.code).toBe(code);
        expect(error.kind).toBe(`llm.claude_cli_${code}`);
        expect(error.name).toBe("ClaudeCliError");
        expect(error.cli).toBe("claude");
        expect(error.cause).toBe(cause);
    });

    it("a generic CLI error is not a ClaudeCliError", () => {
        const error = new CliModelError("codex", "failed");
        expect(error).not.toBeInstanceOf(ClaudeCliError);
        expect(error.name).toBe("CliModelError");
    });
});
