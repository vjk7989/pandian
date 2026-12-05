import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { isSingleUser, resolveBind } from "../lib/localUser";

// Edge cases for the single-user loopback bind (A2). The happy paths live in
// localModeBind.test.ts; this file attacks the boundaries of "loopback",
// the exact-match env switches, and the real entrypoint's refusal path.

const backendRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(backendRoot, "..");
const single = {} as NodeJS.ProcessEnv;

function refusal(host: string | undefined, env: NodeJS.ProcessEnv = single): string {
  const r = resolveBind(host, env);
  expect(r.ok, `${JSON.stringify(host)} should be refused`).toBe(false);
  return r.ok ? "" : r.message;
}

describe("resolveBind: what counts as loopback in single-user mode", () => {
  it.each([undefined, ""])("unset or empty HOST (%j) binds 127.0.0.1", (host) => {
    expect(resolveBind(host, single)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it.each(["LOCALHOST", "LocalHost"])("loopback match is case-insensitive (%s), host is passed through", (host) => {
    expect(resolveBind(host, single)).toEqual({ ok: true, host });
  });

  it.each([
    "0.0.0.0",
    "::",
    "192.168.1.20",
    "10.0.0.5",
    "myserver",
    "pandian.example.com",
  ])("refuses non-loopback %s", (host) => {
    expect(refusal(host)).toContain(host);
  });

  // Conservative by design: only the three canonical spellings pass. These
  // are technically loopback (or a bracketed URL form Node cannot listen on),
  // but refusing them fails closed with an actionable message. Documented
  // here so a future widening of the allowlist is a deliberate change.
  it.each(["127.0.0.2", "127.255.255.254", "::ffff:127.0.0.1", "[::1]", "0:0:0:0:0:0:0:1", "localhost."])(
    "refuses non-canonical loopback spelling %s (fails closed)",
    (host) => {
      refusal(host);
    },
  );

  // index.ts trims HOST before calling resolveBind; resolveBind itself does
  // not. A caller that forgets to trim is refused rather than let through.
  it("does not trim: ' 127.0.0.1 ' passed raw is refused (index.ts trims first)", () => {
    refusal(" 127.0.0.1 ");
  });

  it("PANDIAN_ALLOW_REMOTE=1 keeps a loopback host as configured", () => {
    expect(resolveBind("::1", { PANDIAN_ALLOW_REMOTE: "1" })).toEqual({ ok: true, host: "::1" });
  });
});

describe("resolveBind: exact-match switches", () => {
  it.each(["true", "TRUE", "yes", " 1", "1 ", "01", "1\n", "on", "0", ""])(
    "PANDIAN_ALLOW_REMOTE=%j does not override the refusal",
    (value) => {
      refusal("0.0.0.0", { PANDIAN_ALLOW_REMOTE: value });
      // And an unset HOST still binds loopback, not every interface.
      expect(resolveBind(undefined, { PANDIAN_ALLOW_REMOTE: value })).toEqual({ ok: true, host: "127.0.0.1" });
    },
  );

  it.each(["false", "no", " 0", "0 ", "00", "", "1"])(
    "PANDIAN_SINGLE_USER=%j stays single-user and refuses 0.0.0.0",
    (value) => {
      refusal("0.0.0.0", { PANDIAN_SINGLE_USER: value });
    },
  );

  it.each([
    ["0.0.0.0", "0.0.0.0"],
    ["::", "::"],
    ["myserver", "myserver"],
    ["127.0.0.1", "127.0.0.1"],
    [undefined, undefined],
  ])("multi-user mode passes HOST %j through unchanged", (host, expected) => {
    expect(resolveBind(host, { PANDIAN_SINGLE_USER: "0" })).toEqual({ ok: true, host: expected });
  });

  it("multi-user wins even when PANDIAN_ALLOW_REMOTE is junk", () => {
    expect(resolveBind("0.0.0.0", { PANDIAN_SINGLE_USER: "0", PANDIAN_ALLOW_REMOTE: "no" })).toEqual({
      ok: true,
      host: "0.0.0.0",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // resolveBind's notion of single-user must match isSingleUser(), which
  // decides whether auth is skipped. A mismatch would mean a no-login server
  // treated as multi-user for binding purposes.
  it.each(["0", "1", "false", " 0", "00", ""])(
    "agrees with isSingleUser() for PANDIAN_SINGLE_USER=%j",
    (value) => {
      vi.stubEnv("PANDIAN_SINGLE_USER", value);
      vi.stubEnv("PANDIAN_ALLOW_REMOTE", "");
      expect(resolveBind("0.0.0.0").ok).toBe(!isSingleUser());
    },
  );
});

describe("resolveBind: refusal message", () => {
  it("is one line, names the host and every way out, and carries no stack", () => {
    const message = refusal("192.168.1.20");
    expect(message).toContain("192.168.1.20");
    expect(message).toContain("PANDIAN_ALLOW_REMOTE=1");
    expect(message).toContain("PANDIAN_SINGLE_USER=0");
    expect(message).toContain("127.0.0.1");
    expect(message).not.toMatch(/[\r\n]/);
    expect(message).not.toMatch(/\bat \S+ \(|Error:/);
  });
});

describe("index.ts startup ordering (source)", () => {
  const source = readFileSync(path.join(backendRoot, "src/index.ts"), "utf8");

  it("trims HOST, resolves the bind at module load and exits 1 on refusal before main()", () => {
    expect(source).toMatch(/resolveBind\(process\.env\.HOST\?\.trim\(\) \|\| undefined\)/);
    const resolveAt = source.indexOf("resolveBind(process.env.HOST");
    const exitAt = source.indexOf("process.exit(1)", resolveAt);
    const mainAt = source.indexOf("async function main(");
    const listenAt = source.indexOf("listenOrFail(\n");
    expect(resolveAt).toBeGreaterThan(-1);
    expect(exitAt).toBeGreaterThan(resolveAt);
    expect(mainAt).toBeGreaterThan(exitAt);
    expect(listenAt).toBeGreaterThan(mainAt);
    // The refusal is printed, not thrown: a throw would print a stack.
    expect(source.slice(resolveAt, exitAt)).toMatch(/console\.error\(bind\.message\)/);
  });

  it("passes the resolved host (not raw process.env.HOST) to listenOrFail", () => {
    const listenCall = source.slice(source.indexOf("listenOrFail(\n"));
    expect(listenCall).toMatch(/undefined,\s*HOST,\s*\)/);
    expect(source).toMatch(/const HOST = bind\.host;/);
    expect(source.match(/process\.env\.HOST/g)).toHaveLength(1);
  });
});

// Process-level: spawn the real entrypoint (same pattern as
// lifecycleGate.test.ts). The refusal path exits before main(), so it never
// binds a port. The override paths are driven into the lifecycle gate's
// "migration missing" exit via a stub PostgREST, which also exits before
// listen, proving the bind check let them through without opening 0.0.0.0.
async function runIndex(env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const inherited = { ...process.env };
  for (const key of ["HOST", "PANDIAN_SINGLE_USER", "PANDIAN_ALLOW_REMOTE"]) delete inherited[key];
  const child: ChildProcess = spawn(
    process.execPath,
    ["--import", pathToFileURL(path.join(backendRoot, "node_modules/tsx/dist/loader.mjs")).href, path.join(backendRoot, "src/index.ts")],
    {
      cwd: backendRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...inherited,
        DOTENV_CONFIG_PATH: path.join(backendRoot, "does-not-exist.env"),
        SENTRY_DISABLED: "true",
        PORT: "0",
        WORKERS_MODE: "inline",
        QUEUE_DRIVER: "postgres",
        DB_JOBS_POLL_MS: "60000",
        SUPABASE_SECRET_KEY: "not-a-real-key",
        SUPABASE_PUBLISHABLE_KEY: "not-a-real-key",
        ...env,
      },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  const timeout = setTimeout(() => child.kill("SIGKILL"), 45_000);
  const [code] = (await once(child, "exit")) as [number | null];
  clearTimeout(timeout);
  return { code, stdout, stderr };
}

function stubSupabase(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.startsWith("/rest/v1/rpc/document_lifecycle_version")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("0");
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"message":"stub: not found"}');
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

describe("index.ts process: single-user non-loopback HOST", () => {
  let stub: Server | null = null;
  afterEach(() => {
    stub?.close();
    stub = null;
  });

  it.each(["0.0.0.0", "  192.168.1.20  "])(
    "HOST=%j exits 1 with the one-line refusal on stderr and no stack",
    async (host) => {
      const { code, stdout, stderr } = await runIndex({ HOST: host, SUPABASE_URL: "http://127.0.0.1:9" });
      expect(code).toBe(1);
      const line = stderr.split(/\r?\n/).find((l) => l.startsWith("Refusing to listen on"));
      expect(line, stderr).toBeDefined();
      expect(line).toContain(host.trim());
      expect(line).toContain("PANDIAN_ALLOW_REMOTE=1");
      expect(stderr).not.toMatch(/^\s+at /m);
      expect(stdout).not.toMatch(/Pandian backend running on port/);
      expect(stdout + stderr).not.toMatch(/document-lifecycle/);
    },
    60_000,
  );

  it.each([
    ["PANDIAN_ALLOW_REMOTE=1", { PANDIAN_ALLOW_REMOTE: "1" }],
    ["PANDIAN_SINGLE_USER=0", { PANDIAN_SINGLE_USER: "0" }],
  ])("%s lets HOST=0.0.0.0 past the bind check", async (_label, extra) => {
    const { server, url } = await stubSupabase();
    stub = server;
    const { code, stdout, stderr } = await runIndex({ HOST: "0.0.0.0", SUPABASE_URL: url, ...extra });
    expect(stdout + stderr).not.toMatch(/Refusing to listen/);
    // Stops at the lifecycle gate, before listen, so no real 0.0.0.0 bind.
    expect(stdout + stderr).toMatch(/document-lifecycle migration is not applied/);
    expect(stdout).not.toMatch(/Pandian backend running on port/);
    expect(code).toBe(1);
  }, 60_000);

  it("PANDIAN_ALLOW_REMOTE=true does not let HOST=0.0.0.0 past the bind check", async () => {
    const { code, stderr } = await runIndex({
      HOST: "0.0.0.0",
      PANDIAN_ALLOW_REMOTE: "true",
      SUPABASE_URL: "http://127.0.0.1:9",
    });
    expect(code).toBe(1);
    expect(stderr).toMatch(/^Refusing to listen on 0\.0\.0\.0/m);
  }, 60_000);
});

describe("Compose files", () => {
  function composeFiles(): string[] {
    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 3) walk(full, depth + 1);
        } else if (/^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/.test(entry.name)) {
          found.push(full);
        }
      }
    };
    walk(repoRoot, 0);
    return found;
  }

  type PortSpec = string | number | { published?: string | number; host_ip?: string };

  it("finds the root docker-compose.yml", () => {
    expect(composeFiles().map((f) => path.relative(repoRoot, f))).toContain("docker-compose.yml");
  });

  it("every published port in every compose file is bound to 127.0.0.1", () => {
    const offenders: string[] = [];
    for (const file of composeFiles()) {
      const compose = parseYaml(readFileSync(file, "utf8")) ?? {};
      for (const [name, svc] of Object.entries<{ ports?: PortSpec[] }>(compose.services ?? {})) {
        for (const port of svc?.ports ?? []) {
          const ok =
            typeof port === "object"
              ? port.host_ip === "127.0.0.1" || port.published === undefined
              : /^127\.0\.0\.1:.+:\d+(\/(tcp|udp))?$/.test(String(port));
          if (!ok) offenders.push(`${path.relative(repoRoot, file)} ${name}: ${JSON.stringify(port)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the backend container runs single-user with PANDIAN_ALLOW_REMOTE=1 and no HOST pin", () => {
    const compose = parseYaml(readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8"));
    const env: string[] = compose.services.backend.environment;
    expect(env).toContain("PANDIAN_ALLOW_REMOTE=1");
    // Pinning HOST to loopback inside the container would make the published
    // port unreachable; pinning PANDIAN_SINGLE_USER=0 would change the mode.
    expect(env.some((e) => /^HOST=/.test(e))).toBe(false);
    expect(env.some((e) => /^PANDIAN_SINGLE_USER=/.test(e))).toBe(false);
  });

  it("only the backend service opts out of the loopback bind", () => {
    const compose = parseYaml(readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8"));
    const optedOut = Object.entries<{ environment?: string[] | Record<string, string> }>(compose.services)
      .filter(([, svc]) => {
        const env = svc.environment;
        if (!env) return false;
        return Array.isArray(env)
          ? env.some((e) => e.startsWith("PANDIAN_ALLOW_REMOTE="))
          : "PANDIAN_ALLOW_REMOTE" in env;
      })
      .map(([name]) => name);
    expect(optedOut).toEqual(["backend"]);
  });
});

describe(".env.example files", () => {
  it.each([".env.example", "backend/.env.example"])("%s documents both switches", (file) => {
    const text = readFileSync(path.join(repoRoot, file), "utf8");
    expect(text).toMatch(/^#?\s*PANDIAN_SINGLE_USER=0\s*$/m);
    expect(text).toMatch(/^#?\s*PANDIAN_ALLOW_REMOTE=1\s*$/m);
    // Commented out: copying the example must not opt anyone out silently.
    expect(text).not.toMatch(/^PANDIAN_ALLOW_REMOTE=/m);
    expect(text).not.toMatch(/^PANDIAN_SINGLE_USER=/m);
  });
});
