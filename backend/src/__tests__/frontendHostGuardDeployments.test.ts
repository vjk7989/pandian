import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { hostAllowed } from "../lib/hostAllow";

// The web app's DNS-rebinding guard (A2c, ADR-19) reads PANDIAN_SINGLE_USER
// and PANDIAN_ALLOWED_HOSTS from the Next server's environment. This file
// reads docker-compose.yml and checks the frontend container gets both, that
// an empty PANDIAN_SINGLE_USER keeps the guard on, and that the frontend and
// backend containers reach the same decision for the names a browser uses.

const repoRoot = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");

type ComposeService = {
  environment?: string[] | Record<string, string>;
  env_file?: unknown;
  ports?: string[];
  healthcheck?: { test?: string | string[] };
};
const compose = parseYaml(read("docker-compose.yml")) as { services: Record<string, ComposeService> };

function envList(service: ComposeService): Record<string, string> {
  const env = service.environment ?? [];
  if (!Array.isArray(env)) return { ...env };
  return Object.fromEntries(
    env.map((entry) => {
      const i = entry.indexOf("=");
      return i < 0 ? [entry, ""] : [entry.slice(0, i), entry.slice(i + 1)];
    }),
  );
}

/** Compose interpolation for ${VAR}, ${VAR:-def} and ${VAR:+alt}; `vars` is the root .env. */
function interpolate(value: string, vars: Record<string, string>): string {
  let out = "";
  let i = 0;
  while (i < value.length) {
    if (value.startsWith("${", i)) {
      let depth = 0;
      let j = i;
      for (; j < value.length; j++) {
        if (value.startsWith("${", j)) {
          depth++;
          j++;
        } else if (value[j] === "}" && --depth === 0) break;
      }
      const body = value.slice(i + 2, j);
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:-|:\+)([\s\S]*))?$/.exec(body);
      if (!m) throw new Error(`unsupported interpolation: ${body}`);
      const [, name, op, arg = ""] = m;
      const set = (vars[name] ?? "") !== "";
      if (op === ":-") out += set ? vars[name] : interpolate(arg, vars);
      else if (op === ":+") out += set ? interpolate(arg, vars) : "";
      else out += vars[name] ?? "";
      i = j + 1;
    } else {
      out += value[i++];
    }
  }
  return out;
}

const serviceEnv = (name: string, rootEnv: Record<string, string>) => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(envList(compose.services[name]))) env[k] = interpolate(v, rootEnv);
  return env;
};

/** The frontend container has no env_file: its environment is only the list above. */
const frontendEnv = (rootEnv: Record<string, string>) => serviceEnv("frontend", rootEnv);

/** The backend also loads the root .env through env_file; `environment:` wins. */
const backendEnv = (rootEnv: Record<string, string>) => ({ ...rootEnv, ...serviceEnv("backend", rootEnv) });

describe("docker-compose.yml: the frontend's Host guard settings", () => {
  it("passes PANDIAN_SINGLE_USER and PANDIAN_ALLOWED_HOSTS to the frontend container", () => {
    const raw = envList(compose.services.frontend);
    expect(raw.PANDIAN_SINGLE_USER).toBe("${PANDIAN_SINGLE_USER:-}");
    expect(raw.PANDIAN_ALLOWED_HOSTS).toBe("${PANDIAN_ALLOWED_HOSTS:-}");
  });

  it("with nothing set, the frontend gets an empty PANDIAN_SINGLE_USER and the guard is on", () => {
    const env = frontendEnv({});
    expect(env.PANDIAN_SINGLE_USER).toBe("");
    expect(env.PANDIAN_ALLOWED_HOSTS).toBe("");
    expect(hostAllowed("evil.example:3000", env)).toBe(false);
    expect(hostAllowed("localhost:3000", env)).toBe(true);
    expect(hostAllowed("127.0.0.1:3000", env)).toBe(true);
    expect(hostAllowed("[::1]:3000", env)).toBe(true);
  });

  it("does not admit the in-network service names to the frontend by default", () => {
    // Only browsers call the frontend; "backend" is listed for the backend alone.
    const env = frontendEnv({});
    for (const host of ["backend:3001", "frontend:3000", "gateway:8000", "host.docker.internal:3000"]) {
      expect(hostAllowed(host, env), host).toBe(false);
    }
  });

  it.each(["0 ", " 0", "false", "1"])("PANDIAN_SINGLE_USER=%j in the root .env keeps the frontend guard on", (value) => {
    expect(hostAllowed("evil.example", frontendEnv({ PANDIAN_SINGLE_USER: value }))).toBe(false);
  });

  it('PANDIAN_SINGLE_USER=0 in the root .env turns the guard off for the frontend and the backend', () => {
    const root = { PANDIAN_SINGLE_USER: "0" };
    expect(frontendEnv(root).PANDIAN_SINGLE_USER).toBe("0");
    expect(hostAllowed("app.firm.example", frontendEnv(root))).toBe(true);
    expect(hostAllowed("app.firm.example", backendEnv(root))).toBe(true);
  });

  it("a root PANDIAN_ALLOWED_HOSTS reaches the frontend unchanged", () => {
    const env = frontendEnv({ PANDIAN_ALLOWED_HOSTS: "pandian.lan,https://firm.example:8443/" });
    expect(env.PANDIAN_ALLOWED_HOSTS).toBe("pandian.lan,https://firm.example:8443/");
    expect(hostAllowed("pandian.lan:3000", env)).toBe(true);
    expect(hostAllowed("firm.example", env)).toBe(true);
    expect(hostAllowed("evil.example", env)).toBe(false);
  });

  it.each([
    {},
    { PANDIAN_ALLOWED_HOSTS: "pandian.lan" },
    { PANDIAN_ALLOWED_HOSTS: "pandian.lan, 10.0.0.5" },
    { PANDIAN_SINGLE_USER: "" },
    { PANDIAN_SINGLE_USER: "0" },
    { PANDIAN_SINGLE_USER: "0", PANDIAN_ALLOWED_HOSTS: "pandian.lan" },
  ])("frontend and backend decide alike for browser-facing names under %j", (root) => {
    const fe = frontendEnv(root as Record<string, string>);
    const be = backendEnv(root as Record<string, string>);
    for (const host of [
      "localhost:3000",
      "127.0.0.1:3000",
      "[::1]:3000",
      "pandian.lan:3000",
      "10.0.0.5",
      "evil.example",
      "localhost.evil.example",
    ]) {
      expect(hostAllowed(host, fe), `${host} frontend vs backend`).toBe(hostAllowed(host, be));
    }
  });

  it("publishes the frontend on loopback only", () => {
    const ports = compose.services.frontend.ports ?? [];
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) expect(port).toMatch(/^127\.0\.0\.1:/);
  });

  it("no healthcheck probes the frontend on a Host its guard refuses", () => {
    const env = frontendEnv({});
    for (const [name, service] of Object.entries(compose.services)) {
      const test = service.healthcheck?.test;
      if (!test) continue;
      const text = Array.isArray(test) ? test.join(" ") : test;
      for (const [, host] of text.matchAll(/https?:\/\/([^/\s"'`]+)/g)) {
        if (name === "frontend" || /^frontend(:|$)/.test(host) || host.endsWith(":3000")) {
          expect(hostAllowed(host, env), `${name} healthcheck uses ${host}`).toBe(true);
        }
      }
    }
  });
});
