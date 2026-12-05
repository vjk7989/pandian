import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({ present: new Set<string>() }));
vi.mock("node:fs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("node:fs")>()),
    statSync: (p: unknown) => {
        if (!files.present.has(String(p).toLowerCase())) throw new Error("ENOENT");
        return { isFile: () => true };
    },
}));
vi.mock("node:path", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:path")>();
    return { ...actual, default: actual.win32 };
});

import { resolveExecutable } from "./spawnUtil";

const env = { PATH: "C:\\a;C:\\b", PATHEXT: ".EXE;.CMD" };

beforeEach(() => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    files.present = new Set(["c:\\a\\agent-reach.cmd", "c:\\b\\agent-reach.exe"]);
});
afterEach(() => vi.restoreAllMocks());

describe("resolveExecutable", () => {
    it("takes the first match by default, a .cmd shim included", () => {
        expect(resolveExecutable("agent-reach", env)).toBe("C:\\a\\agent-reach.cmd");
    });

    it("goes on to later PATH entries when the caller refuses a candidate", () => {
        const notShim = (candidate: string) => !/\.(?:cmd|bat)$/i.test(candidate);
        expect(resolveExecutable("agent-reach", env, notShim)).toBe("C:\\b\\agent-reach.exe");
    });

    it("returns null when every candidate is refused", () => {
        expect(resolveExecutable("agent-reach", env, () => false)).toBeNull();
    });
});
