import { describe, expect, it } from "vitest";
import { allowedHostnames, hostAllowed, hostnameOf, remoteWithoutHostsWarning } from "./hostAllow";

// The shared allow-list (A2c, ADR-19), byte-identical in @pandian/client and
// used by the web app's proxy and the backend's hostGuard. The A2b table in
// middleware/hostGuardEdges.test.ts covers the common variants through the
// middleware; this file attacks the module directly with values no
// well-behaved client sends.

describe("hostAllowed: control characters and look-alikes", () => {
  it.each([
    "localhost\r\nX-Injected: 1",
    "localhost\u0000",
    "localhost\u0000.evil.example",
    "\u0000localhost",
    "localhost :3000", // space before the port stays part of the name
    "ｌocalhost", // fullwidth l
    "lоcalhost", // Cyrillic o
    "localhost​",
    "１２７.0.0.1",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "%6cocalhost",
    "localhost%00",
    "[::1%25lo0]",
    "[fe80::1]",
  ])("refuses %j", (host) => {
    expect(hostAllowed(host, {})).toBe(false);
  });

  it("keeps whitespace around the whole value harmless", () => {
    for (const host of [" localhost ", "\tlocalhost:3000\t", "localhost: 3000", " [::1] ", "localhost\n"]) {
      expect(hostAllowed(host, {}), JSON.stringify(host)).toBe(true);
    }
  });

  it("decides a very long Host quickly and refuses it", () => {
    const host = `${"a.".repeat(50_000)}localhost`;
    const started = Date.now();
    expect(hostAllowed(host, {})).toBe(false);
    expect(hostAllowed(`[${":".repeat(100_000)}`, {})).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("documents the lenient tail handling (unsendable by a browser)", () => {
    // Each still names a loopback host, so accepting it widens nothing.
    expect(hostnameOf("localhost.:3000.")).toBe("localhost");
    expect(hostnameOf("[localhost]")).toBe("localhost");
    expect(hostnameOf("[127.0.0.1]")).toBe("127.0.0.1");
    expect(hostnameOf("localhost:evil.example")).toBe("localhost");
    expect(hostnameOf("[::1]evil.example")).toBe("::1");
  });
});

describe("hostAllowed: the single-user switch", () => {
  it("is on when PANDIAN_SINGLE_USER is unset or empty, off only for exactly '0'", () => {
    expect(hostAllowed("evil.example", {})).toBe(false);
    expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: undefined })).toBe(false);
    expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: "" })).toBe(false);
    expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: "0 " })).toBe(false);
    expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: "0" })).toBe(true);
    expect(hostAllowed(undefined, { PANDIAN_SINGLE_USER: "0" })).toBe(true);
  });
});

describe("allowedHostnames", () => {
  it("returns a fresh set: mutating one result cannot widen the next decision", () => {
    const first = allowedHostnames({});
    first.add("evil.example");
    expect(allowedHostnames({}).has("evil.example")).toBe(false);
    expect(hostAllowed("evil.example", {})).toBe(false);
  });

  it("a bracketed or ported IPv6 entry is stored without brackets", () => {
    const names = allowedHostnames({ PANDIAN_ALLOWED_HOSTS: "[fd00::5]:3000, http://[fd00::6]:8080/" });
    expect(names.has("fd00::5")).toBe(true);
    expect(names.has("fd00::6")).toBe(true);
    expect(hostAllowed("[fd00::5]:3000", { PANDIAN_ALLOWED_HOSTS: "[fd00::5]" })).toBe(true);
  });

  it("an entry with control characters never matches a clean name", () => {
    const env = { PANDIAN_ALLOWED_HOSTS: "pandian.lan\u0000,evil\nexample" };
    expect(hostAllowed("pandian.lan", env)).toBe(false);
    expect(hostAllowed("evil", env)).toBe(false);
    expect(hostAllowed("example", env)).toBe(false);
  });
});

describe("remoteWithoutHostsWarning", () => {
  it("warns only for a remote bind in single-user mode with no extra name", () => {
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1" })).toMatch(/PANDIAN_ALLOWED_HOSTS/);
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_SINGLE_USER: "" })).not.toBeNull();
    expect(remoteWithoutHostsWarning({})).toBeNull();
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "true" })).toBeNull();
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_SINGLE_USER: "0" })).toBeNull();
    expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: "pandian.lan" })).toBeNull();
  });

  it("still warns when the list names only local or unparseable entries", () => {
    for (const list of ["localhost", "LOCALHOST.:3000, 127.0.0.1", "[::1]", ",,", "http://"]) {
      expect(remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: list }), list).not.toBeNull();
    }
  });

  it("never includes the configured names", () => {
    const text = remoteWithoutHostsWarning({ PANDIAN_ALLOW_REMOTE: "1", PANDIAN_ALLOWED_HOSTS: "localhost" }) ?? "";
    expect(text).not.toContain("PANDIAN_ALLOWED_HOSTS=localhost");
  });
});
