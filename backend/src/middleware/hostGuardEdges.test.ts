import type { NextFunction, Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedHostnames, hostAllowed, hostnameOf } from "./hostGuard";

// Edge cases for the DNS-rebinding guard (A2b). The happy paths live in
// hostGuard.test.ts; this file attacks the Host parser, the allow-list
// parser and the middleware's response/logging contract.

const single: NodeJS.ProcessEnv = {};

describe("hostnameOf: Host header variants", () => {
  it.each([
    ["LocalHost:3001", "localhost"],
    ["LOCALHOST.:3001", "localhost"],
    ["localhost:", "localhost"], // empty port
    ["127.0.0.1:99999", "127.0.0.1"], // out-of-range port is not the guard's concern
    ["127.0.0.1:0", "127.0.0.1"],
    ["[::1]:", "::1"],
    ["[::1]:99999", "::1"],
    ["[::1].", "::1"],
    ["\tlocalhost\t", "localhost"],
    ["BACKEND", "backend"],
  ])("%j -> %j", (header, expected) => {
    expect(hostnameOf(header)).toBe(expected);
  });

  it.each(["[", "[]", "[]:3001", ":3001", ".", ".:3001"])("%j has no hostname", (header) => {
    expect(hostnameOf(header)).toBeNull();
  });

  it("strips only one trailing dot, so 'localhost..' stays unmatched", () => {
    expect(hostnameOf("localhost..")).toBe("localhost.");
  });

  it("a bare IPv6 address keeps its last group (no port can be split off)", () => {
    expect(hostnameOf("::1:3001")).toBe("::1:3001");
  });
});

describe("hostAllowed: names that must be refused in single-user mode", () => {
  it.each([
    // *.localhost: Chrome/Firefox resolve it to loopback, so a page on
    // evil.localhost is itself local. It is still refused: only the exact
    // name is trusted, and the operator can list a subdomain if needed.
    "evil.localhost",
    "evil.localhost:3001",
    "localhost.evil.example",
    "localhost.evil.example.",
    "localhost..",
    "localhost:3001:3001",
    "127.1",
    "2130706433", // 127.0.0.1 as a decimal integer
    "0x7f000001",
    "127.000.000.001",
    "[0:0:0:0:0:0:0:1]:3001", // ::1 in long form: not a form a browser sends
    "0:0:0:0:0:0:0:1",
    "[::]:3001",
    "::",
    "[::1:3001",
    "local host",
    "*",
    "backend", // only allowed when listed (Compose lists it)
    "host.docker.internal",
  ])("refuses %j", (host) => {
    expect(hostAllowed(host, single)).toBe(false);
  });

  it("accepts trailing-dot loopback IPs only in the canonical form", () => {
    // "127.0.0.1." is a FQDN-ish spelling a browser normalizes away, so the
    // stripped name matches. Documented, not a hole: it is still loopback.
    expect(hostnameOf("127.0.0.1.")).toBe("127.0.0.1");
  });

  it("lenient parsing: trailing text after a bracketed IPv6 address is ignored", () => {
    // A browser never emits this, and it cannot name a rebinding domain,
    // but it shows hostnameOf does not reject junk after ']'.
    expect(hostnameOf("[::1]evil.example")).toBe("::1");
  });
});

describe("hostAllowed: single-user switch is the exact string '0'", () => {
  it.each(["", "false", "no", "off", " 0", "0 ", "00", "1"])(
    "PANDIAN_SINGLE_USER=%j still guards",
    (value) => {
      expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: value })).toBe(false);
    },
  );
});

describe("allowedHostnames: PANDIAN_ALLOWED_HOSTS parsing", () => {
  it("always contains exactly the three local names when unset or empty", () => {
    for (const value of [undefined, "", ",", " , , ", "\t"]) {
      expect([...allowedHostnames({ PANDIAN_ALLOWED_HOSTS: value })].sort()).toEqual(
        ["127.0.0.1", "::1", "localhost"],
      );
    }
  });

  it("trims, lower-cases, drops ports, trailing dots and empty entries", () => {
    const set = allowedHostnames({
      PANDIAN_ALLOWED_HOSTS: "  Pandian.LAN. ,, backend:3001,[FD00::5]:3001,  192.168.1.20  ,",
    });
    expect(set.has("pandian.lan")).toBe(true);
    expect(set.has("backend")).toBe(true);
    expect(set.has("fd00::5")).toBe(true);
    expect(set.has("192.168.1.20")).toBe(true);
    expect(set.has("")).toBe(false);
    expect(hostAllowed("PANDIAN.lan:443", { PANDIAN_ALLOWED_HOSTS: "pandian.lan" })).toBe(true);
    expect(hostAllowed("[fd00::5]:3001", { PANDIAN_ALLOWED_HOSTS: "[FD00::5]" })).toBe(true);
  });

  it("does not split on whitespace or semicolons: one entry is one name", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: "a.lan b.lan;c.lan" };
    expect(hostAllowed("a.lan", env)).toBe(false);
    expect(hostAllowed("b.lan", env)).toBe(false);
    expect(hostAllowed("c.lan", env)).toBe(false);
  });

  it('"*" is not a wildcard: it only matches a literal "*" Host', () => {
    const env = { PANDIAN_ALLOWED_HOSTS: "*" };
    expect(hostAllowed("evil.example", env)).toBe(false);
    expect(hostAllowed("anything:3001", env)).toBe(false);
    expect(allowedHostnames(env).has("*")).toBe(true);
  });

  it("leading-dot or wildcard-domain entries do not match subdomains", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: ".firm.example,*.firm.example" };
    expect(hostAllowed("app.firm.example", env)).toBe(false);
    expect(hostAllowed("firm.example", env)).toBe(false);
  });

  it("a listed name does not admit its subdomains or look-alikes", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: "backend" };
    expect(hostAllowed("backend.evil.example", env)).toBe(false);
    expect(hostAllowed("evil-backend", env)).toBe(false);
    expect(hostAllowed("backend.", env)).toBe(true);
  });

  it("an entry written as a URL contributes its hostname, not its scheme", () => {
    for (const entry of ["http://pandian.lan", "https://pandian.lan:8443/", "https://PANDIAN.lan/path?q=1"]) {
      const env = { PANDIAN_ALLOWED_HOSTS: entry };
      expect(hostAllowed("pandian.lan", env), entry).toBe(true);
      expect(hostAllowed("pandian.lan:8443", env), entry).toBe(true);
      expect(allowedHostnames(env).has("http"), entry).toBe(false);
      expect(allowedHostnames(env).has("https"), entry).toBe(false);
    }
    expect(hostAllowed("evil.example", { PANDIAN_ALLOWED_HOSTS: "http://pandian.lan" })).toBe(false);
  });

  it("an unparseable URL entry adds nothing", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: "http://" };
    expect(allowedHostnames(env)).toEqual(allowedHostnames({}));
  });

  it("is ignored entirely in multi-user mode, and cannot narrow the local names", () => {
    expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: "0", PANDIAN_ALLOWED_HOSTS: "x" })).toBe(true);
    expect(hostAllowed("localhost", { PANDIAN_ALLOWED_HOSTS: "backend" })).toBe(true);
  });
});

describe("hostGuard middleware contract", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function freshGuard() {
    vi.resetModules();
    return (await import("./hostGuard.js")).hostGuard;
  }

  function fakeRes() {
    const res = {
      statusCode: 200,
      body: undefined as unknown,
      status: vi.fn(function (this: typeof res, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn(function (this: typeof res, body: unknown) {
        this.body = body;
        return this;
      }),
    };
    return res;
  }

  function call(guard: (req: Request, res: Response, next: NextFunction) => void, headers: Record<string, string | undefined>) {
    const res = fakeRes();
    const next = vi.fn();
    guard({ headers } as unknown as Request, res as unknown as Response, next);
    return { res, next };
  }

  it("answers 421 with fixed text, does not call next, and never echoes the Host", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const guard = await freshGuard();
    const hostile = "evil-<script>.example";
    const { res, next } = call(guard, { host: hostile });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(421);
    expect(res.body).toEqual({
      code: "host_not_allowed",
      detail: "This server only answers requests addressed to a local name.",
    });
    expect(JSON.stringify(res.body)).not.toContain("evil");
    for (const args of warn.mock.calls) expect(args.join(" ")).not.toContain("evil");
    // console.error is what the Sentry console bridge forwards: never used.
    expect(error).not.toHaveBeenCalled();
  });

  it("logs the first rejection once per process, not per request", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.stubEnv("PANDIAN_ALLOW_REMOTE", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = await freshGuard();
    warn.mockClear(); // drop any import-time startup warning
    call(guard, { host: "a.example" });
    call(guard, { host: "b.example" });
    call(guard, {});
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("refuses a request with no Host header at all", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = await freshGuard();
    expect(call(guard, {}).res.statusCode).toBe(421);
  });

  it("ignores X-Forwarded-Host in both directions", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = await freshGuard();
    expect(call(guard, { host: "evil.example", "x-forwarded-host": "localhost" }).next).not.toHaveBeenCalled();
    expect(call(guard, { host: "localhost:3001", "x-forwarded-host": "evil.example" }).next).toHaveBeenCalledOnce();
  });

  it("reads the env per request: multi-user passes everything, including no Host", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    const guard = await freshGuard();
    expect(call(guard, { host: "evil.example" }).next).toHaveBeenCalledOnce();
    expect(call(guard, {}).next).toHaveBeenCalledOnce();
  });

  it("picks up PANDIAN_ALLOWED_HOSTS without a restart of the module", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = await freshGuard();
    expect(call(guard, { host: "backend:3001" }).res.statusCode).toBe(421);
    vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "backend");
    expect(call(guard, { host: "backend:3001" }).next).toHaveBeenCalledOnce();
  });

  it("prints the remote-bind startup warning at import time without any Host text", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    vi.stubEnv("PANDIAN_ALLOW_REMOTE", "1");
    vi.stubEnv("PANDIAN_ALLOWED_HOSTS", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await freshGuard();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[host-guard\] .*PANDIAN_ALLOWED_HOSTS/));
  });
});
