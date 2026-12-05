import { describe, expect, it } from "vitest";
import {
  allowedHostnames,
  hostAllowed,
  hostnameOf,
  remoteWithoutHostsWarning,
} from "./hostGuard";

// Single-user mode (the default) unless a case says otherwise.
const single: NodeJS.ProcessEnv = {};

describe("hostnameOf", () => {
  it.each([
    ["localhost", "localhost"],
    ["LOCALHOST", "localhost"],
    ["localhost.", "localhost"],
    ["127.0.0.1:3001", "127.0.0.1"],
    ["[::1]:3001", "::1"],
    ["[::1]", "::1"],
    ["::1", "::1"],
    ["  localhost:80  ", "localhost"],
    ["backend:3001", "backend"],
  ])("%s -> %s", (header, expected) => {
    expect(hostnameOf(header)).toBe(expected);
  });

  it.each([undefined, "", "   ", "[::1"])("%j has no hostname", (header) => {
    expect(hostnameOf(header)).toBeNull();
  });
});

describe("hostAllowed in single-user mode", () => {
  it.each([
    "localhost",
    "LOCALHOST",
    "localhost.",
    "localhost:3001",
    "127.0.0.1",
    "127.0.0.1:3001",
    "[::1]:3001",
    "::1",
  ])("serves %s", (host) => {
    expect(hostAllowed(host, single)).toBe(true);
  });

  it.each([
    "evil.example",
    "evil.example:3001",
    "localhost.evil.example",
    "127.0.0.1.nip.io",
    "127.0.0.1.evil.example:3001",
    "evil.example/localhost",
    "user@localhost",
    "localhost@evil.example",
    "0.0.0.0",
    "127.0.0.2",
    "[::ffff:127.0.0.1]:3001",
    "::ffff:127.0.0.1",
    "",
    undefined,
  ])("refuses %j (IPv4-mapped IPv6 is deliberately not accepted)", (host) => {
    expect(hostAllowed(host, single)).toBe(false);
  });

  it("accepts the names the operator lists, and only those", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: " Backend , pandian.lan:3001 ,," };
    expect(hostAllowed("backend:3001", env)).toBe(true);
    expect(hostAllowed("pandian.lan", env)).toBe(true);
    expect(hostAllowed("localhost", env)).toBe(true);
    expect(hostAllowed("evil.example", env)).toBe(false);
    expect(hostAllowed("backend.evil.example", env)).toBe(false);
    expect(allowedHostnames(env).has("")).toBe(false);
  });

  it("with ALLOW_REMOTE=1 and no list, still accepts only the local names", () => {
    const env = { PANDIAN_ALLOW_REMOTE: "1" };
    expect(hostAllowed("localhost:3001", env)).toBe(true);
    expect(hostAllowed("192.168.1.20:3001", env)).toBe(false);
    expect(hostAllowed("evil.example", env)).toBe(false);
  });

  it("with ALLOW_REMOTE=1 and a list, accepts the listed names", () => {
    const env = { PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: "192.168.1.20" };
    expect(hostAllowed("192.168.1.20:3001", env)).toBe(true);
    expect(hostAllowed("evil.example", env)).toBe(false);
  });
});

describe("hostAllowed in multi-user mode", () => {
  it.each(["evil.example", "app.firm.test:443", "", undefined])("serves %j", (host) => {
    expect(hostAllowed(host, { PANDIAN_SINGLE_USER: "0" })).toBe(true);
  });
});

describe("remoteWithoutHostsWarning", () => {
  it("warns only for a remote bind with nothing listed in single-user mode", () => {
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1" })).toMatch(/PANDIAN_ALLOWED_HOSTS/);
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: "backend" })).toBeNull();
    expect(remoteWithoutHostsWarning({})).toBeNull();
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_SINGLE_USER: "0" })).toBeNull();
  });
});

describe("the hosts the deployments use", () => {
  it("accepts the desktop backend (127.0.0.1:<port>) and a dev backend (localhost:3001)", () => {
    expect(hostAllowed("127.0.0.1:43111", single)).toBe(true);
    expect(hostAllowed("localhost:3001", single)).toBe(true);
  });

  it("accepts the Compose service name the frontend and the add-in host use, via the compose setting", () => {
    // docker-compose.yml: PANDIAN_ALLOWED_HOSTS=backend[,extra]
    expect(hostAllowed("backend:3001", { PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: "backend" })).toBe(true);
  });
});
