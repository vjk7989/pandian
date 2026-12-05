import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({ spawn: vi.fn(), existsSync: vi.fn((_p: unknown) => false) }));
vi.mock("node:child_process", () => ({ spawn: proc.spawn }));
vi.mock("node:fs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:fs")>()),
    existsSync: proc.existsSync,
    statSync: (p: unknown) => {
        if (!proc.existsSync(p)) throw new Error("ENOENT");
        return { isFile: () => true };
    },
}));

const host = vi.hoisted(() => ({ win32Path: false }));
// Windows cases run on any host: node:path switches to path.win32 for them.
vi.mock("node:path", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:path")>();
    const proxy = new Proxy(actual, {
        get: (_target, key) => Reflect.get(host.win32Path ? actual.win32 : actual.posix, key),
    });
    return { ...actual, default: proxy };
});

import { CliModelError } from "./cliErrors";
import { completeGenericCli, streamGenericCli } from "./genericCli";

class FakeChild extends EventEmitter {
    pid = 4242;
    stdout = new PassThrough();
    stderr = new PassThrough();
    stdinData = "";
    stdin = Object.assign(new PassThrough(), {});
    constructor() {
        super();
        this.stdin.on("data", (d) => (this.stdinData += String(d)));
    }
    finish(code: number) {
        this.stdout.end();
        this.stderr.end();
        setImmediate(() => this.emit("close", code));
    }
}

let child: FakeChild;
const base = {
    model: "cli/codex",
    systemPrompt: "Be brief.",
    messages: [{ role: "user" as const, content: "SECRET question; rm -rf /" }],
};
const tick = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
    child = new FakeChild();
    proc.spawn.mockReset().mockImplementation(() => child);
    proc.existsSync.mockReset().mockReturnValue(false);
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    host.win32Path = false;
    vi.unstubAllEnvs();
});

const platform = (value: string) => {
    host.win32Path = value === "win32";
    vi.spyOn(process, "platform", "get").mockReturnValue(value as NodeJS.Platform);
    if (value !== "win32") {
        // Every CLI is found in an absolute PATH entry.
        vi.stubEnv("PATH", "/usr/bin");
        proc.existsSync.mockReturnValue(true);
    }
};

describe("spawning", () => {
    it.each([
        ["codex", "codex", ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--color", "never", "-"]],
        ["gemini", "gemini", ["-p", "Answer the conversation provided on stdin."]],
        ["agy", "agy", ["-p", "Answer the conversation provided on stdin."]],
    ] as const)("runs %s with fixed args, the prompt on stdin only", async (cli, command, args) => {
        platform("linux");
        const done = streamGenericCli(cli, base);
        await tick();
        child.stdout.write("ok");
        child.finish(0);
        await done;

        const [file, argv, options] = proc.spawn.mock.calls[0]!;
        expect(String(file).endsWith(command)).toBe(true);
        expect(path.isAbsolute(String(file))).toBe(true);
        expect(argv).toEqual(args);
        expect(JSON.stringify(argv)).not.toContain("SECRET");
        expect(child.stdinData).toBe("Be brief.\n\nSECRET question; rm -rf /");
        expect(options.cwd).toBe(tmpdir());
        expect(options.shell).toBeUndefined();
    });

    it("passes only the allowlisted environment", async () => {
        platform("linux");
        vi.stubEnv("CODEX_HOME", "/home/me/.codex");
        vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "secret");
        vi.stubEnv("OPENAI_API_KEY", "secret");
        const done = streamGenericCli("codex", base);
        await tick();
        child.stdout.write("ok");
        child.finish(0);
        await done;

        const { env } = proc.spawn.mock.calls[0]![2];
        expect(env).toMatchObject({ PATH: "/usr/bin", CODEX_HOME: "/home/me/.codex" });
        expect(env).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
        expect(env).not.toHaveProperty("OPENAI_API_KEY");
    });

    it("runs a Windows .cmd shim through cmd.exe with only the fixed args", async () => {
        platform("win32");
        vi.stubEnv("PATH", "C:\\npm");
        vi.stubEnv("PATHEXT", ".COM;.EXE;.CMD");
        vi.stubEnv("ComSpec", "C:\\Windows\\System32\\cmd.exe");
        proc.existsSync.mockImplementation((p: unknown) => String(p).endsWith("gemini.cmd"));
        const done = streamGenericCli("gemini", base);
        await tick();
        child.stdout.write("ok");
        child.finish(0);
        await done;

        const [file, argv, options] = proc.spawn.mock.calls[0]!;
        expect(file).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(argv.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
        expect(argv[3]).toMatch(/gemini\.cmd" "-p" "Answer the conversation provided on stdin\."/);
        expect(JSON.stringify(argv)).not.toContain("SECRET");
        expect(options.windowsVerbatimArguments).toBe(true);
        expect(child.stdinData).toContain("SECRET");
    });

    it("runs a Windows .exe directly", async () => {
        platform("win32");
        vi.stubEnv("PATH", "C:\\bin");
        proc.existsSync.mockImplementation((p: unknown) => String(p).endsWith("codex.exe"));
        const done = streamGenericCli("codex", base);
        await tick();
        child.stdout.write("ok");
        child.finish(0);
        await done;
        expect(String(proc.spawn.mock.calls[0]![0])).toMatch(/codex\.exe$/);
    });

    it("reports not_installed when a Windows PATH has no such CLI", async () => {
        platform("win32");
        vi.stubEnv("PATH", "C:\\bin");
        const error = await streamGenericCli("agy", base).catch((e) => e);
        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe("not_installed");
        expect(error.message).toBe("Antigravity CLI (agy) is not installed or not on PATH.");
        expect(proc.spawn).not.toHaveBeenCalled();
    });
});

describe("output", () => {
    it("streams stdout chunks as deltas in order and returns the text", async () => {
        platform("linux");
        const events: string[] = [];
        const done = streamGenericCli("codex", {
            ...base,
            callbacks: { onContentDelta: (t) => events.push(t) },
        });
        await tick();
        child.stdout.write("Hel");
        await tick();
        child.stdout.write("lo");
        await tick();
        child.finish(0);

        await expect(done).resolves.toEqual({ fullText: "Hello" });
        expect(events).toEqual(["Hel", "lo"]);
    });

    it("completes a one-shot prompt", async () => {
        platform("linux");
        const done = completeGenericCli("codex", { model: "cli/codex", user: "q" });
        await tick();
        child.stdout.write("42");
        child.finish(0);
        await expect(done).resolves.toBe("42");
        expect(child.stdinData).toBe("q");
    });
});

describe("failures", () => {
    const RAW = "SECRET raw cli output C:\\Users\\me token=abc";

    it.each([
        ["a failing exit", RAW, 1, "failed"],
        ["a login message", `${RAW} not logged in`, 1, "not_logged_in"],
        ["a rate limit", `${RAW} 429 rate limit`, 1, "rate_limited"],
        ["exit 127", "", 127, "not_installed"],
    ] as const)("maps %s to %s without leaking stderr", async (_l, stderr, exit, code) => {
        platform("linux");
        const done = streamGenericCli("codex", base).catch((e) => e);
        await tick();
        child.stderr.write(stderr);
        child.finish(exit);
        const error = await done;

        expect(error).toBeInstanceOf(CliModelError);
        expect(error.code).toBe(code);
        expect(error.kind).toBe(`llm.codex_cli_${code}`);
        expect(error.message).not.toContain("SECRET");
        expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain("SECRET");
    });

    it("maps a spawn ENOENT to not_installed", async () => {
        platform("linux");
        const done = streamGenericCli("codex", base).catch((e) => e);
        await tick();
        child.emit("error", Object.assign(new Error("spawn codex ENOENT SECRET"), { code: "ENOENT" }));
        const error = await done;
        expect(error.code).toBe("not_installed");
        expect(error.message).toBe("Codex CLI is not installed or not on PATH.");
    });
});

describe("abort", () => {
    it("kills the process group and rejects with the abort reason", async () => {
        platform("linux");
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const controller = new AbortController();
        const deltas: string[] = [];
        const done = streamGenericCli("codex", {
            ...base,
            abortSignal: controller.signal,
            callbacks: { onContentDelta: (t) => deltas.push(t) },
        }).catch((e) => e);
        await tick();
        child.stdout.write("part");
        await tick();
        controller.abort(new DOMException("Stopped", "AbortError"));
        child.stdout.write("late");
        await tick();

        expect((await done).name).toBe("AbortError");
        expect(kill).toHaveBeenCalledWith(-4242, "SIGKILL");
        expect(deltas).toEqual(["part"]);
        kill.mockRestore();
    });

    it("kills the tree with taskkill on Windows", async () => {
        platform("win32");
        vi.stubEnv("PATH", "C:\\bin");
        proc.existsSync.mockImplementation((p: unknown) => String(p).endsWith("codex.exe"));
        const controller = new AbortController();
        const done = streamGenericCli("codex", { ...base, abortSignal: controller.signal }).catch((e) => e);
        await tick();
        proc.spawn.mockImplementation(() => new EventEmitter());
        controller.abort();
        await done;
        expect(proc.spawn).toHaveBeenLastCalledWith(
            "taskkill",
            ["/pid", "4242", "/T", "/F"],
            expect.any(Object),
        );
    });

    it("does not spawn when already aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            streamGenericCli("codex", { ...base, abortSignal: controller.signal }),
        ).rejects.toBeDefined();
        expect(proc.spawn).not.toHaveBeenCalled();
    });
});

// Opt-in: runs the real codex CLI (needs a logged-in install).
describe.skipIf(process.env.PANDIAN_CLI_SMOKE !== "1")("real codex smoke", () => {
    it("answers a trivial prompt", async () => {
        const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
        proc.spawn.mockImplementation(real.spawn as never);
        proc.existsSync.mockImplementation(
            (await vi.importActual<typeof import("node:fs")>("node:fs")).existsSync as never,
        );
        const text = await completeGenericCli("codex", { model: "cli/codex", user: "Reply with the single word OK." });
        expect(text.length).toBeGreaterThan(0);
    }, 120_000);
});
