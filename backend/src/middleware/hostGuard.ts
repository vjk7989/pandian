import type { NextFunction, Request, Response } from "express";
import { isSingleUser } from "../lib/localUser";

/**
 * DNS-rebinding guard for single-user local mode (ADR-7).
 *
 * Single-user mode signs every request in as the local user, and the loopback
 * bind only stops other machines. A hostile site whose name resolves to
 * 127.0.0.1 still makes the victim's browser send requests here, carrying
 * that site's name in `Host`. So a request is served only when its Host is a
 * local name or one the operator listed in PANDIAN_ALLOWED_HOSTS.
 *
 * Only `Host` is read: `X-Forwarded-Host` is client-controlled and is never
 * trusted. Multi-user mode (PANDIAN_SINGLE_USER=0) is not guarded: those
 * deployments authenticate every request and run behind their own proxy.
 */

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
    name = value.split(":")[0];
  }
  name = name.toLowerCase().replace(/\.$/, "");
  return name || null;
}

/** Local names plus the operator's PANDIAN_ALLOWED_HOSTS (comma-separated). */
export function allowedHostnames(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const listed = (env.PANDIAN_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => hostnameOf(entryHost(entry.trim())))
    .filter((h): h is string => h !== null);
  return new Set([...LOCAL_HOSTNAMES, ...listed]);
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

/**
 * Whether a request with this Host header may be served. IPv4-mapped IPv6
 * (`::ffff:127.0.0.1`) is deliberately not accepted: no browser sends it as a
 * Host, so a request carrying it is not a normal local visit.
 */
export function hostAllowed(
  hostHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.PANDIAN_SINGLE_USER === "0") return true;
  const name = hostnameOf(hostHeader);
  return name !== null && allowedHostnames(env).has(name);
}

/** The startup warning for a remote bind with nothing listed, or null. */
export function remoteWithoutHostsWarning(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.PANDIAN_SINGLE_USER === "0" || env.PANDIAN_ALLOW_REMOTE !== "1") return null;
  if (allowedHostnames(env).size > LOCAL_HOSTNAMES.length) return null;
  return "PANDIAN_ALLOW_REMOTE=1 with no PANDIAN_ALLOWED_HOSTS: only localhost, 127.0.0.1 and ::1 are accepted as Host. List the names clients use to reach this server.";
}

let rejectionLogged = false;

export function hostGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isSingleUser() || hostAllowed(req.headers.host)) {
    next();
    return;
  }
  if (!rejectionLogged) {
    rejectionLogged = true;
    // Once per process, and never the host itself: it is attacker-chosen text.
    console.warn("[host-guard] rejected a request whose Host is not local (further rejections are not logged)");
  }
  res.status(421).json({
    code: "host_not_allowed",
    detail: "This server only answers requests addressed to a local name.",
  });
}

const startupWarning = remoteWithoutHostsWarning();
if (startupWarning) console.warn(`[host-guard] ${startupWarning}`);
