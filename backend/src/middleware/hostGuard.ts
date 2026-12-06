import type { NextFunction, Request, Response } from "express";
import {
  allowedHostnames as sharedAllowedHostnames,
  hostAllowed as sharedHostAllowed,
  remoteWithoutHostsWarning as sharedRemoteWithoutHostsWarning,
} from "../lib/hostAllow";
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

export { hostnameOf } from "../lib/hostAllow";

/** Local names plus the operator's PANDIAN_ALLOWED_HOSTS (comma-separated). */
export const allowedHostnames = (env: NodeJS.ProcessEnv = process.env) => sharedAllowedHostnames(env);

/** Whether a request with this Host header may be served (see lib/hostAllow.ts). */
export const hostAllowed = (hostHeader: string | undefined, env: NodeJS.ProcessEnv = process.env) =>
  sharedHostAllowed(hostHeader, env);

/** The startup warning for a remote bind with nothing listed, or null. */
export const remoteWithoutHostsWarning = (env: NodeJS.ProcessEnv = process.env) =>
  sharedRemoteWithoutHostsWarning(env);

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
