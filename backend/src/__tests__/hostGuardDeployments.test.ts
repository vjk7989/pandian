import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { hostAllowed } from "../middleware/hostGuard";

// The DNS-rebinding guard (A2b) refuses any Host that is not local or listed
// in PANDIAN_ALLOWED_HOSTS. This file reads the real deployment configs and
// checks that every legitimate caller of the backend sends a Host the guard
// accepts with the backend's own configured environment.

const repoRoot = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");

type ComposeService = {
  image?: string;
  environment?: string[] | Record<string, string>;
  healthcheck?: { test?: string | string[] };
  depends_on?: string[] | Record<string, unknown>;
  volumes?: string[];
  command?: string | string[];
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

/**
 * Compose's interpolation for the forms this file uses: ${VAR}, ${VAR:-def},
 * ${VAR:+alt} (alt may itself contain ${...}). `vars` is the root .env.
 */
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

function backendEnv(rootEnv: Record<string, string>): NodeJS.ProcessEnv {
  const raw = envList(compose.services.backend);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(raw)) env[k] = interpolate(v, rootEnv);
  return env;
}

/** Every http URL in a string, as a Host header (`host[:port]`). */
function urlHosts(text: string): string[] {
  return [...text.matchAll(/https?:\/\/([^/\s"'`]+)/g)].map((m) => m[1]);
}

describe("docker-compose.yml: callers of the backend", () => {
  it("the backend service runs single-user (the guard is active) and lists 'backend'", () => {
    const env = backendEnv({});
    expect(env.PANDIAN_SINGLE_USER).toBeUndefined();
    expect(env.PANDIAN_ALLOWED_HOSTS).toBe("backend");
    expect(env.PORT).toBe("3001");
  });

  it("appends the root .env's PANDIAN_ALLOWED_HOSTS after 'backend'", () => {
    expect(backendEnv({ PANDIAN_ALLOWED_HOSTS: "pandian.lan,10.0.0.5" }).PANDIAN_ALLOWED_HOSTS)
      .toBe("backend,pandian.lan,10.0.0.5");
    const env = backendEnv({ PANDIAN_ALLOWED_HOSTS: "pandian.lan" });
    expect(hostAllowed("pandian.lan:3001", env)).toBe(true);
    expect(hostAllowed("backend:3001", env)).toBe(true);
    expect(hostAllowed("evil.example", env)).toBe(false);
  });

  it("every service URL that targets the backend uses a Host the backend's env accepts", () => {
    const env = backendEnv({});
    const callers: string[] = [];
    for (const [name, service] of Object.entries(compose.services)) {
      if (name === "backend") continue;
      for (const value of Object.values(envList(service))) {
        for (const host of urlHosts(interpolate(value, {}))) {
          if (/^(backend)(:|$)/i.test(host) || host.endsWith(":3001")) {
            callers.push(`${name} -> ${host}`);
            expect(hostAllowed(host, env), `${name} reaches the backend as ${host}`).toBe(true);
          }
        }
      }
    }
    // The frontend's /api gateway is the one in-compose caller today.
    expect(callers).toContain("frontend -> backend:3001");
  });

  it("the frontend defaults API_BASE_URL to the backend service", () => {
    const env = envList(compose.services.frontend);
    expect(interpolate(env.API_BASE_URL, {})).toBe("http://backend:3001");
  });

  it("the nginx gateway proxies only to Supabase services, never to the backend", () => {
    const gateway = compose.services.gateway;
    expect(gateway.image).toMatch(/^nginx/);
    const conf = read("supabase/gateway.conf");
    const upstreams = [...conf.matchAll(/set \$\w+ ([^;]+);/g)].map((m) => m[1].trim());
    const passes = [...conf.matchAll(/proxy_pass\s+([^;]+);/g)].map((m) => m[1].trim());
    expect(upstreams.length + passes.length).toBeGreaterThan(0);
    for (const target of [...upstreams, ...passes]) expect(target).not.toMatch(/backend|3001/);
  });

  it("no container healthcheck probes the backend on a non-local Host", () => {
    const env = backendEnv({});
    for (const [name, service] of Object.entries(compose.services)) {
      const test = service.healthcheck?.test;
      if (!test) continue;
      const text = Array.isArray(test) ? test.join(" ") : test;
      for (const host of urlHosts(text)) {
        if (name === "backend" || /^backend(:|$)/.test(host) || host.endsWith(":3001")) {
          expect(hostAllowed(host, env), `${name} healthcheck uses ${host}`).toBe(true);
        }
      }
    }
  });

  it("if the backend ever gets a healthcheck, it must use localhost/127.0.0.1", () => {
    const hc = compose.services.backend.healthcheck?.test;
    if (!hc) return; // none today; the desktop supervisor probes /health itself
    const text = Array.isArray(hc) ? hc.join(" ") : hc;
    for (const host of urlHosts(text)) expect(hostAllowed(host, {})).toBe(true);
  });
});

describe("Dockerfiles: HEALTHCHECK probes", () => {
  it.each(["backend/Dockerfile", "frontend/Dockerfile"])("%s probes only allowed Hosts", (file) => {
    const text = read(file);
    for (const line of text.split("\n").filter((l) => /HEALTHCHECK/i.test(l))) {
      for (const host of urlHosts(line)) expect(hostAllowed(host, {})).toBe(true);
    }
  });
});

describe("in-repo proxies forward a Host the guard accepts", () => {
  it("the Next /api gateway strips the browser's Host, so fetch sends API_BASE_URL's host", () => {
    const failure = read("frontend/src/app/api/[...path]/upstreamFailure.ts");
    const hop = /HOP_BY_HOP_HEADERS\s*=\s*\[([\s\S]*?)\]/.exec(failure)?.[1] ?? "";
    expect(hop).toMatch(/["']host["']/);
    const route = read("frontend/src/app/api/[...path]/route.ts");
    expect(route).toMatch(/forwardableHeaders\(request\.headers\)/);
    // The browser's Host goes in X-Forwarded-Host, which the guard ignores.
    expect(route).toMatch(/x-forwarded-host/);
    expect(route).not.toMatch(/headers\.set\(\s*["']host["']/i);
  });

  it("the Word add-in production server rewrites Host to the backend origin's host", () => {
    const server = read("word-addin/server.mjs");
    expect(server).toMatch(/headers\.host\s*=\s*backend\.host/);
  });

  it("the Word add-in dev proxy uses changeOrigin (Host = target host) with a localhost default", () => {
    const webpack = read("word-addin/webpack.config.js");
    const api = /context:\s*\[\s*["']\/api["']\s*\][\s\S]*?changeOrigin:\s*(true|false)/.exec(webpack);
    expect(api?.[1]).toBe("true");
    const target = /API_PROXY_TARGET\s*\|\|\s*["']([^"']+)["']/.exec(webpack)?.[1] ?? "";
    expect(hostAllowed(new URL(target).host, {})).toBe(true);
  });

  it("the documented add-in container origin (http://backend:3001) is accepted under Compose's list", () => {
    const docs = read("docs/deployment.md");
    const origins = [...docs.matchAll(/WORD_ADDIN_BACKEND_ORIGIN=(\S+)/g)].map((m) => m[1]);
    expect(origins.length).toBeGreaterThan(0);
    for (const origin of origins) {
      expect(hostAllowed(new URL(origin).host, backendEnv({})), origin).toBe(true);
    }
  });
});

describe("desktop app and CI", () => {
  it("the desktop frontend and supervisor reach the backend on localhost", () => {
    const config = read("desktop/src/local/config.js");
    const url = /BACKEND_URL\s*=\s*`([^`]+)`/.exec(config)?.[1] ?? "";
    const host = new URL(url.replace(/\$\{[^}]+\}/g, "43111")).host;
    expect(hostAllowed(host, {})).toBe(true);
  });

  it("the e2e workflow points the frontend and wait-on at an allowed backend Host", () => {
    const wf = read(".github/workflows/e2e.yml");
    const hosts = urlHosts(wf).filter((h) => h.endsWith(":3001"));
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(hostAllowed(host, {}), host).toBe(true);
  });

  it("the local e2e stack script writes an allowed API_BASE_URL", () => {
    const script = read("scripts/e2e-local-stack.sh");
    const hosts = urlHosts(script).filter((h) => h.endsWith(":3001"));
    for (const host of hosts) expect(hostAllowed(host, {}), host).toBe(true);
  });

  it("stack/integration tests run multi-user by default, and supertest's Host is loopback anyway", () => {
    const vitestConfig = read("backend/vitest.config.mts");
    expect(vitestConfig).toMatch(/PANDIAN_SINGLE_USER:\s*["']0["']/);
    // supertest binds an ephemeral listener and addresses it as 127.0.0.1:<port>.
    expect(hostAllowed("127.0.0.1:54321", {})).toBe(true);
  });

  it("the stack-tests workflow runs the suite through vitest (inherits that env)", () => {
    const wf = read(".github/workflows/stack-tests.yml");
    expect(wf).toMatch(/npx vitest run src\/__tests__\/integration\/\*\.supabase\.test\.ts/);
    expect(wf).not.toMatch(/PANDIAN_SINGLE_USER/);
  });
});
