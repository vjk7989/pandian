// Mirrored across backend (src/lib/hostAllow.ts) and @pandian/client;
// hostAllow.sync.test.ts enforces parity. Framework-free: no Node or DOM types.
//
// DNS-rebinding allow-list for single-user local mode (ADR-7, ADR-19). Every
// request is the local user, and a loopback bind only stops other machines: a
// hostile site whose name resolves to 127.0.0.1 still reaches the server, with
// its own name in `Host`. So a request is served only when its Host is a local
// name or one the operator listed in PANDIAN_ALLOWED_HOSTS. Only `Host` is
// read; X-Forwarded-Host is client-controlled and never trusted.

type Env = Record<string, string | undefined>;

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "::1"];

/**
 * The hostname part of a Host header, lower-cased and without a trailing dot,
 * or null when there is none. Handles `host`, `host:port`, `[v6]`, `[v6]:port`
 * and a bare `::1`. Anything else (userinfo, paths, spaces) is not a hostname
 * and is returned as written, so it can never match the allow-list.
 */
export function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const value = hostHeader.trim();
  if (!value) return null;
  let name: string;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end < 0) return null;
    name = value.slice(1, end);
  } else if (value.split(":").length > 2) {
    name = value; // bare IPv6, no port possible
  } else {
    name = value.split(":")[0] ?? "";
  }
  name = name.toLowerCase().replace(/\.$/, "");
  return name || null;
}

/** A list entry may be a bare name or a URL ("https://pandian.lan:8443/"). */
function entryHost(entry: string): string {
  if (!entry.includes("://")) return entry;
  try {
    return new URL(entry).host;
  } catch {
    return "";
  }
}

/** Local names plus the operator's PANDIAN_ALLOWED_HOSTS (comma-separated, no wildcards). */
export function allowedHostnames(env: Env): Set<string> {
  const listed = (env.PANDIAN_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => hostnameOf(entryHost(entry.trim())))
    .filter((h): h is string => h !== null);
  return new Set([...LOCAL_HOSTNAMES, ...listed]);
}

/**
 * Whether a request with this Host header may be served. Multi-user mode
 * (PANDIAN_SINGLE_USER=0) is not guarded: those deployments authenticate every
 * request and run behind their own proxy. IPv4-mapped IPv6 (`::ffff:127.0.0.1`)
 * is deliberately not accepted: no browser sends it as a Host.
 */
export function hostAllowed(hostHeader: string | undefined, env: Env): boolean {
  if (env.PANDIAN_SINGLE_USER === "0") return true;
  const name = hostnameOf(hostHeader);
  return name !== null && allowedHostnames(env).has(name);
}

/** The startup warning for a remote bind with nothing listed, or null. */
export function remoteWithoutHostsWarning(env: Env): string | null {
  if (env.PANDIAN_SINGLE_USER === "0" || env.PANDIAN_ALLOW_REMOTE !== "1") return null;
  if (allowedHostnames(env).size > LOCAL_HOSTNAMES.length) return null;
  return "PANDIAN_ALLOW_REMOTE=1 with no PANDIAN_ALLOWED_HOSTS: only localhost, 127.0.0.1 and ::1 are accepted as Host. List the names clients use to reach this server.";
}
