import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { resolveBind } from "../lib/localUser";

const single = {} as NodeJS.ProcessEnv;

describe("resolveBind", () => {
  it("binds 127.0.0.1 by default in single-user mode", () => {
    expect(resolveBind(undefined, single)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it.each(["127.0.0.1", "::1", "localhost"])("accepts loopback host %s", (host) => {
    expect(resolveBind(host, single)).toEqual({ ok: true, host });
  });

  it.each(["0.0.0.0", "192.168.1.20", "::"])("refuses %s in single-user mode", (host) => {
    const r = resolveBind(host, single);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("PANDIAN_ALLOW_REMOTE=1");
      expect(r.message).not.toContain("\n");
    }
  });

  it("PANDIAN_ALLOW_REMOTE=1 allows it, and leaves an unset host to listen everywhere", () => {
    const env = { PANDIAN_ALLOW_REMOTE: "1" };
    expect(resolveBind("0.0.0.0", env)).toEqual({ ok: true, host: "0.0.0.0" });
    expect(resolveBind(undefined, env)).toEqual({ ok: true, host: undefined });
  });

  it.each(["true", "0", "yes", ""])("PANDIAN_ALLOW_REMOTE=%j does not override", (value) => {
    expect(resolveBind("0.0.0.0", { PANDIAN_ALLOW_REMOTE: value }).ok).toBe(false);
  });

  it("is unchanged in multi-user mode", () => {
    const env = { PANDIAN_SINGLE_USER: "0" };
    expect(resolveBind("0.0.0.0", env)).toEqual({ ok: true, host: "0.0.0.0" });
    expect(resolveBind(undefined, env)).toEqual({ ok: true, host: undefined });
  });
});

describe("docker-compose.yml", () => {
  it("publishes only on loopback, and lets the backend container listen on all interfaces", () => {
    const compose = parseYaml(
      readFileSync(path.resolve(__dirname, "../../../docker-compose.yml"), "utf8"),
    );
    for (const [name, svc] of Object.entries<{ ports?: string[] }>(compose.services)) {
      for (const port of svc.ports ?? []) {
        expect(port, `${name} publishes ${port}`).toMatch(/^127\.0\.0\.1:/);
      }
    }
    expect(compose.services.backend.environment).toContain("PANDIAN_ALLOW_REMOTE=1");
  });
});
