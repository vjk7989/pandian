// Helpers for running a local executable without a shell: find it on PATH as an
// absolute file, and stop it with everything it started.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";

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
 * searched in the spawn cwd, the shared temp directory. `accept` lets a caller
 * refuse a candidate (a .cmd shim, say) and go on to later PATH entries.
 */
export function resolveExecutable(
    command: string,
    env: Record<string, string>,
    accept: (candidate: string) => boolean = () => true,
): string | null {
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
            if (isFile(candidate) && accept(candidate)) return candidate;
        }
    }
    return null;
}

export function killTree(child: ReturnType<typeof spawn>): void {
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
