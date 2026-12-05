import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({
    spawn: vi.fn((..._args: unknown[]): unknown => undefined),
    installed: { value: true },
    realFs: { value: false },
}));
vi.mock("node:child_process", () => ({ spawn: proc.spawn }));
vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return {
        ...actual,
        statSync: (p: unknown) => {
        if (proc.realFs.value) return actual.statSync(p as string);
        if (!proc.installed.value || !String(p).endsWith("agent-reach")) throw new Error("ENOENT");
        return { isFile: () => true };
        },
    };
});

import { agentReachHandles, readWithAgentReach } from "../agentReach";

class FakeChild extends EventEmitter {
    pid = 777;
    stdout = new PassThrough();
    kill = vi.fn();
    finish(code: number) {
        this.stdout.end();
        setImmediate(() => this.emit("close", code));
    }
}

let child: FakeChild;
const tick = () => new Promise((r) => setImmediate(r));
const URL_ = "https://www.youtube.com/watch?v=abc";
const ok = (text = "Transcript text", title = "A video") =>
    JSON.stringify({ ok: true, channel: "youtube", items: [{ title, url: URL_, text }], error: null });

beforeEach(() => {
    child = new FakeChild();
    proc.installed.value = true;
    proc.realFs.value = false;
    proc.spawn.mockReset().mockImplementation(() => child);
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    vi.stubEnv("PATH", "/usr/bin");
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

async function run(output: string, code = 0, signal?: AbortSignal) {
    const done = readWithAgentReach(URL_, signal);
    await tick();
    child.stdout.write(output);
    child.finish(code);
    return done;
}

describe("which URLs Agent-Reach reads", () => {
    it.each([
        "https://www.youtube.com/watch?v=1",
        "https://youtu.be/abc",
        "https://old.reddit.com/r/law",
        "https://x.com/a/status/1",
        "https://twitter.com/a",
        "https://www.bilibili.com/video/BV1",
        "https://www.xiaohongshu.com/explore/1",
        "https://www.linkedin.com/in/someone",
        "https://github.com/Panniantong/Agent-Reach",
    ])("handles %s", (url) => expect(agentReachHandles(url)).toBe(true));

    it.each([
        "https://example.com/page",
        "https://notyoutube.com/",
        "https://youtube.com.evil.example/",
        "ftp://github.com/x",
        "not a url",
    ])("leaves %s to the normal reader", (url) => expect(agentReachHandles(url)).toBe(false));
});

describe("readWithAgentReach", () => {
    it("is skipped when agent-reach is not on PATH", async () => {
        proc.installed.value = false;
        await expect(readWithAgentReach(URL_, undefined)).resolves.toBeNull();
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("runs exactly `agent-reach read <url>`, with no shell, in tmpdir, with the allowlisted env", async () => {
        vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "secret");
        vi.stubEnv("OPENAI_API_KEY", "secret");
        vi.stubEnv("HOME", "/home/me");
        await run(ok());

        const [file, argv, options] = proc.spawn.mock.calls[0] as [string, string[], Record<string, unknown>];
        expect(file.endsWith("agent-reach")).toBe(true);
        expect(argv).toEqual(["read", URL_]);
        expect(options.shell).toBeUndefined();
        expect(options.cwd).toBe(tmpdir());
        const env = options.env as Record<string, string>;
        expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/me" });
        expect(env).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
        expect(env).not.toHaveProperty("OPENAI_API_KEY");
    });

    it("maps the JSON item to a page", async () => {
        await expect(run(ok("  Hello  ", " Title "))).resolves.toEqual({
            url: URL_,
            title: "Title",
            text: "Hello",
        });
    });

    it.each([
        ["bad JSON", "not json", 0],
        ["ok false", JSON.stringify({ ok: false, items: [], error: { code: "x" } }), 0],
        ["no items", JSON.stringify({ ok: true, items: [] }), 0],
        ["empty text", ok("   "), 0],
        ["a non-zero exit", ok(), 1],
    ])("treats %s as not readable", async (_label, output, code) => {
        await expect(run(output, code)).resolves.toBeNull();
    });

    it("logs a failure without the CLI's output", async () => {
        await run("SECRET-output", 2);
        expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(
            "SECRET-output",
        );
    });

    it("gives up on output over the cap and kills the process", async () => {
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const done = readWithAgentReach(URL_, undefined);
        await tick();
        child.stdout.write("x".repeat(4 * 1024 * 1024 + 1));
        await expect(done).resolves.toBeNull();
        expect(kill).toHaveBeenCalledWith(-777, "SIGKILL");
    });

    it("stops the process and returns null when aborted", async () => {
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const controller = new AbortController();
        const done = readWithAgentReach(URL_, controller.signal);
        await tick();
        controller.abort();
        await expect(done).resolves.toBeNull();
        expect(kill).toHaveBeenCalledWith(-777, "SIGKILL");
    });

    it("does not start when already aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(readWithAgentReach(URL_, controller.signal)).resolves.toBeNull();
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("times out after 60 seconds", async () => {
        vi.useFakeTimers();
        try {
            const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
            const done = readWithAgentReach(URL_, undefined);
            await vi.advanceTimersByTimeAsync(60_001);
            await expect(done).resolves.toBeNull();
            expect(kill).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("returns null when spawn throws or errors", async () => {
        proc.spawn.mockImplementation(() => {
            throw new Error("EINVAL");
        });
        await expect(readWithAgentReach(URL_, undefined)).resolves.toBeNull();
    });
});

// Opt-in: runs the real agent-reach (installed and on PATH).
describe.skipIf(process.env.PANDIAN_AGENT_REACH_SMOKE !== "1")("real agent-reach smoke", () => {
    it("reads a GitHub repository page", async () => {
        const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
        proc.spawn.mockImplementation(real.spawn as never);
        vi.spyOn(process, "platform", "get").mockRestore();
        vi.unstubAllEnvs();
        proc.realFs.value = true;
        const page = await readWithAgentReach("https://github.com/Panniantong/agent-reach", undefined);
        expect(page?.text.length ?? 0).toBeGreaterThan(0);
    }, 120_000);
});
