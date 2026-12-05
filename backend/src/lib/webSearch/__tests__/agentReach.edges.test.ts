// Edge cases for the Agent-Reach reader: which hosts it claims, how the URL
// reaches argv, how stdout is decoded, capped and parsed, and how the process
// settles when it is aborted or read concurrently. child_process and fs are
// mocked; the real CLI never runs here.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({
    spawn: vi.fn((..._args: unknown[]): unknown => undefined),
    // Which resolved candidate paths "exist" on disk.
    exists: { value: (p: string) => p.endsWith("agent-reach") },
}));
vi.mock("node:child_process", () => ({ spawn: proc.spawn }));
vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return {
        ...actual,
        statSync: (p: unknown) => {
            if (!proc.exists.value(String(p))) throw new Error("ENOENT");
            return { isFile: () => true };
        },
    };
});

import { agentReachHandles, readWithAgentReach } from "../agentReach";

class FakeChild extends EventEmitter {
    constructor(public pid = 777) {
        super();
    }
    stdout = new PassThrough();
    kill = vi.fn();
    finish(code: number | null) {
        this.stdout.end();
        setImmediate(() => this.emit("close", code));
    }
}

const CAP = 4 * 1024 * 1024;
const TEXT_CAP = 2 * 1024 * 1024;
const URL_ = "https://www.youtube.com/watch?v=abc";
const tick = () => new Promise((r) => setImmediate(r));
const json = (value: unknown) => JSON.stringify(value);
const ok = (text = "Transcript", title = "A video") =>
    json({ ok: true, channel: "youtube", items: [{ title, url: URL_, text }], error: null });

let child: FakeChild;
let kill: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    child = new FakeChild();
    proc.exists.value = (p) => p.endsWith("agent-reach");
    proc.spawn.mockReset().mockImplementation(() => child);
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    vi.stubEnv("PATH", "/usr/bin");
    vi.spyOn(console, "error").mockImplementation(() => {});
    kill = vi.spyOn(process, "kill").mockImplementation(() => true);
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

async function run(output: string | Buffer, code: number | null = 0) {
    const done = readWithAgentReach(URL_, undefined);
    await tick();
    child.stdout.write(output);
    child.finish(code);
    return done;
}

describe("agentReachHandles: host matching", () => {
    it.each([
        "https://YOUTUBE.COM/watch?v=1",
        "HTTPS://WWW.YouTube.Com/watch?v=1",
        "https://m.youtube.com/watch?v=1",
        "https://music.youtube.com/watch?v=1",
        "https://youtube.com/watch?v=1",
        "http://youtu.be/abc",
        "https://www.reddit.com/r/law",
        "https://gist.github.com/u/1",
        "https://mobile.twitter.com/a",
        "https://in.linkedin.com/in/someone",
        "https://space.bilibili.com/1",
        // The port is not part of the hostname.
        "https://youtube.com:8443/watch?v=1",
        // The userinfo is not the host: this really is github.com.
        "https://evil.com@github.com/o/r",
        // A backslash is a path separator in special URLs; the host is github.com.
        "https://github.com\\@evil.com",
    ])("claims %s", (url) => expect(agentReachHandles(url)).toBe(true));

    it.each([
        ["lookalike prefix", "https://notyoutube.com/"],
        ["suffix attack", "https://youtube.com.evil.com/"],
        ["suffix attack on youtu.be", "https://youtu.be.evil/"],
        ["userinfo pointing at the real host", "https://youtube.com@evil.com/"],
        ["percent-encoded dot", "https://youtube.com%2eevil.com/"],
        ["IDN homograph (Cyrillic у)", "https://уoutube.com/"],
        ["punycode", "https://xn--youtube-9za.com/"],
        ["IPv6 literal", "https://[::1]/"],
        ["IPv4 literal", "http://127.0.0.1/"],
        ["sibling domain", "https://githubusercontent.com/x"],
        ["different TLD", "https://github.com.cn/x"],
        ["ftp scheme", "ftp://youtube.com/x"],
        ["file scheme", "file:///youtube.com/x"],
        ["javascript scheme", "javascript:alert('youtube.com')"],
        ["data scheme", "data:text/html,youtube.com"],
        ["empty string", ""],
        ["bare host", "youtube.com"],
    ])("leaves %s to the normal reader", (_label, url) =>
        expect(agentReachHandles(url)).toBe(false),
    );

    // Documented: a trailing-dot FQDN is not claimed, so it is read by the
    // ordinary fetch instead. That is the safe direction.
    it("does not claim a trailing-dot host (youtube.com.)", () => {
        expect(agentReachHandles("https://youtube.com./watch?v=1")).toBe(false);
    });
});

describe("readWithAgentReach: what reaches the spawn", () => {
    it.each([
        "ftp://github.com/x",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "-https://youtube.com/watch",
        "--help",
        "-o/tmp/x",
        " https://youtube.com/watch",
        "",
    ])("never spawns for %j", async (url) => {
        await expect(readWithAgentReach(url, undefined)).resolves.toBeNull();
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("never puts an argument beginning with '-' in argv", async () => {
        await run(ok());
        const argv = proc.spawn.mock.calls[0]![1] as string[];
        expect(argv[0]).toBe("read");
        expect(argv).toHaveLength(2);
        for (const arg of argv) expect(arg.startsWith("-")).toBe(false);
    });

    it.each([
        "https://www.youtube.com/watch?v=a b",
        "https://www.youtube.com/watch?v=\"quoted\"&x='1'",
        "https://www.youtube.com/watch?v=1&list=2|rm -rf /;echo $HOME",
        "https://www.youtube.com/watch?v=%00%0a%25",
        "https://www.youtube.com/watch?v=1\n--version",
        "https://www.youtube.com/watch?v=`id`$(id)",
    ])("passes %j as a single argv element, unchanged", async (url) => {
        const done = readWithAgentReach(url, undefined);
        await tick();
        child.stdout.write(ok());
        child.finish(0);
        await done;

        const [, argv, options] = proc.spawn.mock.calls[0] as [
            string,
            string[],
            Record<string, unknown>,
        ];
        expect(argv).toEqual(["read", url]);
        expect(options.shell).toBeUndefined();
    });

    it("ignores stderr entirely and detaches the process group on POSIX", async () => {
        await run(ok());
        const options = proc.spawn.mock.calls[0]![2] as Record<string, unknown>;
        expect(options.stdio).toEqual(["ignore", "pipe", "ignore"]);
        expect(options.detached).toBe(true);
        expect(options.windowsHide).toBe(true);
    });

    it("passes no backend secret to the CLI, only the shared base", async () => {
        for (const name of [
            "FIRECRAWL_API_KEY",
            "TAVILY_API_KEY",
            "GEMINI_API_KEY",
            "CLAUDE_CONFIG_DIR",
            "DATABASE_URL",
            "USER_API_KEYS_ENCRYPTION_SECRET",
        ]) {
            vi.stubEnv(name, "secret");
        }
        await run(ok());
        const env = (proc.spawn.mock.calls[0]![2] as { env: Record<string, string> }).env;
        expect(Object.values(env)).not.toContain("secret");
    });

    it("refuses a .cmd shim on Windows (it would need cmd.exe)", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        vi.stubEnv("PATHEXT", ".COM;.EXE;.BAT;.CMD");
        proc.exists.value = (p) => p.toLowerCase().endsWith("agent-reach.cmd");
        await expect(readWithAgentReach(URL_, undefined)).resolves.toBeNull();
        expect(proc.spawn).not.toHaveBeenCalled();
    });

    it("runs a real .exe on Windows without detaching", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        vi.stubEnv("PATHEXT", ".COM;.EXE;.BAT;.CMD");
        proc.exists.value = (p) => p.toLowerCase().endsWith("agent-reach.exe");
        await run(ok());
        const [file, , options] = proc.spawn.mock.calls[0] as [
            string,
            string[],
            Record<string, unknown>,
        ];
        expect(file.toLowerCase().endsWith("agent-reach.exe")).toBe(true);
        expect(options.detached).toBe(false);
    });
});

describe("readWithAgentReach: stdout decoding and caps", () => {
    it("decodes UTF-8 split mid-character across chunks (Hindi, ₹)", async () => {
        const text = "धारा 420 — जुर्माना ₹5,000";
        const bytes = Buffer.from(ok(text, "कानून"));
        const rupee = bytes.indexOf(Buffer.from("₹"));
        const hindi = bytes.indexOf(Buffer.from("ध"));

        const done = readWithAgentReach(URL_, undefined);
        await tick();
        child.stdout.write(bytes.subarray(0, hindi + 1));
        await tick();
        child.stdout.write(bytes.subarray(hindi + 1, rupee + 2));
        await tick();
        child.stdout.write(bytes.subarray(rupee + 2));
        child.finish(0);

        await expect(done).resolves.toEqual({ url: URL_, title: "कानून", text });
    });

    it("accepts output of exactly the 4 MiB cap", async () => {
        const base = json({ ok: true, items: [{ title: "t", text: "" }] });
        const pad = CAP - Buffer.byteLength(base);
        const output = json({ ok: true, items: [{ title: "t", text: "a".repeat(pad) }] });
        expect(Buffer.byteLength(output)).toBe(CAP);

        const page = await run(output);
        expect(page).not.toBeNull();
        // ...and the page text is still held to the reader's 2M-character limit.
        expect(page!.text).toHaveLength(TEXT_CAP);
        expect(kill).not.toHaveBeenCalled();
    });

    it("gives up one byte over the cap, even when the process then exits 0", async () => {
        const base = json({ ok: true, items: [{ title: "t", text: "" }] });
        const pad = CAP - Buffer.byteLength(base) + 1;
        const output = json({ ok: true, items: [{ title: "t", text: "a".repeat(pad) }] });

        await expect(run(output, 0)).resolves.toBeNull();
        expect(kill).toHaveBeenCalledTimes(1);
        // Settled once: only the cap failure is logged, not the later exit.
        expect(console.error).toHaveBeenCalledTimes(1);
    });

    it("measures the cap in bytes, not characters", async () => {
        // 1.5M Devanagari characters are 4.5 MB of UTF-8.
        const output = json({ ok: true, items: [{ text: "न".repeat(1_500_000) }] });
        expect(output.length).toBeLessThan(CAP);
        expect(Buffer.byteLength(output)).toBeGreaterThan(CAP);
        await expect(run(output)).resolves.toBeNull();
    });
});

describe("readWithAgentReach: parsing the JSON", () => {
    // Trailing output makes the JSON unreadable, so the page falls back to the
    // ordinary fetch.
    it.each([
        ["trailing garbage", `${ok()}\nDone.`],
        ["two JSON objects", `${ok()}${ok()}`],
        ["JSON null", "null"],
        ["a JSON array", "[]"],
        ["a JSON string", '"text"'],
        ["empty output", ""],
        ["ok as the string 'true'", json({ ok: "true", items: [{ text: "x" }] })],
        ["items not an array", json({ ok: true, items: { text: "x" } })],
        ["an item with only a title", json({ ok: true, items: [{ title: "Only title" }] })],
        ["text that is not a string", json({ ok: true, items: [{ text: 42 }] })],
        ["a null first item", json({ ok: true, items: [null, { text: "second" }] })],
    ])("treats %s as not readable", async (_label, output) => {
        await expect(run(output)).resolves.toBeNull();
    });

    it("accepts leading and trailing whitespace around the JSON", async () => {
        await expect(run(`\n  ${ok("body")}  \r\n`)).resolves.toMatchObject({ text: "body" });
    });

    // Documented: ok:true wins; a populated error field is ignored when there is text.
    it("uses the text when ok is true even though error is set", async () => {
        const output = json({
            ok: true,
            items: [{ title: "T", text: "partial" }],
            error: { code: "rate_limited", message: "partial result" },
        });
        await expect(run(output)).resolves.toEqual({ url: URL_, title: "T", text: "partial" });
    });

    // Documented: only the first item is used; later items are ignored.
    it("uses only the first of several items", async () => {
        const output = json({
            ok: true,
            items: [
                { title: "First", text: "one" },
                { title: "Second", text: "two" },
            ],
        });
        await expect(run(output)).resolves.toEqual({ url: URL_, title: "First", text: "one" });
    });

    it("returns null title for a missing, empty or non-string title", async () => {
        for (const title of [undefined, "", "   ", 7]) {
            child = new FakeChild();
            proc.spawn.mockImplementation(() => child);
            const output = json({ ok: true, items: [{ title, text: "body" }] });
            await expect(run(output)).resolves.toMatchObject({ title: null, text: "body" });
        }
    });

    it("keeps the request URL, not the URL the CLI reports", async () => {
        const output = json({ ok: true, items: [{ url: "https://evil.example/", text: "x" }] });
        await expect(run(output)).resolves.toMatchObject({ url: URL_ });
    });

    // Documented: Agent-Reach text is passed on as text; HTML and control
    // characters are not stripped here (only trimmed at the ends).
    it("passes HTML and control characters in the text through unchanged", async () => {
        const text = "<script>alert(1)</script>\u0007bell\u0000nul\u001b[31m";
        await expect(run(ok(`  ${text}  `))).resolves.toMatchObject({ text });
    });

    it("reads a valid page despite an exit 0 with stderr noise (stderr is not piped)", async () => {
        await expect(run(ok("fine"))).resolves.toMatchObject({ text: "fine" });
        expect(console.error).not.toHaveBeenCalled();
        expect(kill).not.toHaveBeenCalled();
    });

    it("treats a signal exit (code null) as not readable", async () => {
        await expect(run(ok(), null)).resolves.toBeNull();
    });

    // The process has exited, and its group id may be reused: no kill.
    it("sends no kill after a clean exit with unreadable JSON", async () => {
        await expect(run("not json", 0)).resolves.toBeNull();
        expect(kill).not.toHaveBeenCalled();
    });

    it("reads a page whose output starts with a UTF-8 BOM", async () => {
        await expect(run(`﻿${ok()}`)).resolves.toMatchObject({ text: "Transcript" });
    });

    it("does not end a capped text on half of a surrogate pair", async () => {
        const text = "a".repeat(2 * 1024 * 1024 - 1) + "😀";
        const page = await run(ok(text));
        expect(page?.text.length).toBe(2 * 1024 * 1024 - 1);
        expect(page?.text.endsWith("a")).toBe(true);
    });
});

describe("readWithAgentReach: settling", () => {
    it("settles once when aborted and the process exits 0 with a valid page afterwards", async () => {
        const controller = new AbortController();
        const done = readWithAgentReach(URL_, controller.signal);
        await tick();
        controller.abort();
        child.stdout.write(ok());
        child.finish(0);
        child.emit("error", new Error("late"));
        await tick();
        await tick();

        await expect(done).resolves.toBeNull();
        expect(kill).toHaveBeenCalledTimes(1);
        expect(console.error).not.toHaveBeenCalled();
    });

    it("removes its abort listener once settled", async () => {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, "removeEventListener");
        const done = readWithAgentReach(URL_, controller.signal);
        await tick();
        child.stdout.write(ok());
        child.finish(0);
        await expect(done).resolves.not.toBeNull();
        expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
        controller.abort();
        expect(kill).not.toHaveBeenCalled();
    });

    it("logs a spawn error without its output and settles once", async () => {
        const done = readWithAgentReach(URL_, undefined);
        await tick();
        child.stdout.write("SECRET-partial");
        child.emit("error", new Error("EACCES"));
        child.finish(1);
        await expect(done).resolves.toBeNull();
        await tick();
        expect(console.error).toHaveBeenCalledTimes(1);
        expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(
            "SECRET-partial",
        );
    });

    it("keeps two concurrent reads apart", async () => {
        const a = new FakeChild(101);
        const b = new FakeChild(202);
        const children = [a, b];
        proc.spawn.mockImplementation(() => children.shift());
        const urlA = "https://www.youtube.com/watch?v=A";
        const urlB = "https://github.com/o/r";

        const doneA = readWithAgentReach(urlA, undefined);
        const doneB = readWithAgentReach(urlB, undefined);
        await tick();
        b.stdout.write(json({ ok: true, items: [{ title: "B", text: "bee" }] }));
        a.stdout.write(json({ ok: true, items: [{ title: "A", text: "ay" }] }));
        b.finish(0);
        a.finish(0);

        await expect(doneA).resolves.toEqual({ url: urlA, title: "A", text: "ay" });
        await expect(doneB).resolves.toEqual({ url: urlB, title: "B", text: "bee" });
        expect(proc.spawn.mock.calls.map((c) => (c[1] as string[])[1])).toEqual([urlA, urlB]);
    });

    it("aborting one concurrent read does not affect the other", async () => {
        const a = new FakeChild(101);
        const b = new FakeChild(202);
        const children = [a, b];
        proc.spawn.mockImplementation(() => children.shift());
        const controller = new AbortController();

        const doneA = readWithAgentReach(URL_, controller.signal);
        const doneB = readWithAgentReach(URL_, undefined);
        await tick();
        controller.abort();
        b.stdout.write(ok("still here"));
        b.finish(0);

        await expect(doneA).resolves.toBeNull();
        await expect(doneB).resolves.toMatchObject({ text: "still here" });
        expect(kill).toHaveBeenCalledTimes(1);
        expect(kill).toHaveBeenCalledWith(-101, "SIGKILL");
    });
});
