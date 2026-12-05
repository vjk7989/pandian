/// <reference types="office-js" />
import { networkFailure } from "../lib/networkError";
import { responseError } from "../api/client";
import { reportNetworkFailure } from "../lib/errorReporting";
import { reportFault } from "../lib/notify";
import { paneStorage } from "../lib/paneStorage";

const LEGACY_ACCESS_KEY = "pandian_token";
const LEGACY_REFRESH_KEY = "pandian_refresh_token";
const API_BASE = (process.env.REACT_APP_API_BASE_URL || "/api").replace(
  /\/+$/,
  "",
);

export interface AddinAuthUser {
  id: string;
  email: string;
  pendingEmail: string | null;
  createdWithGoogle: boolean;
}

interface SessionState {
  user: AddinAuthUser | null;
  loading: boolean;
  error: string | null;
}

let _user: AddinAuthUser | null = null;
let _loading = true;
let _error: string | null = null;
let _initialized = false;
let _sessionPromise: Promise<AddinAuthUser | null> | null = null;
const _subscribers = new Set<() => void>();

function broadcast(): void {
  _subscribers.forEach((subscriber) => subscriber());
}

export function subscribe(fn: () => void): () => void {
  _subscribers.add(fn);
  return () => _subscribers.delete(fn);
}

export function getSessionState(): SessionState {
  return { user: _user, loading: _loading, error: _error };
}

async function clearLegacyTokenStorage(): Promise<void> {
  // Best-effort cleanup of a storage format no longer read. Nothing the user
  // asked for depends on it, so a failure stays silent. `paneStorage`, not
  // the `OfficeRuntime` global: outside Office that global does not exist,
  // and naming it threw before this `.catch` could see it, so sign-in
  // failed and was reported as a word.session fault.
  await Promise.all([
    paneStorage.removeItem(LEGACY_ACCESS_KEY).catch(() => {}),
    paneStorage.removeItem(LEGACY_REFRESH_KEY).catch(() => {}),
  ]);
}

// Auth routes answer with the same error envelope as the rest of the API,
// so `responseError` (api/client) is reused: the backend's 4xx `detail` is
// kept because it is written for the user, a 5xx body never is, and the
// status/code/request id ride along for `describeError` and support.
//
// Every failure here is filed under operation word.session: a 5xx by
// `responseError`, an unreachable backend by `sessionFetchFailure`, and
// anything else (a body that does not parse, a host error) by the screen
// that shows it or, for the silent refresh, by `refreshSession` itself.

/** The transport failed before the backend answered: report it, then wrap it. */
function sessionFetchFailure(
  error: unknown,
  request: { method: "GET"; url: string },
): Error {
  reportNetworkFailure(error, { ...request, operation: "word.session" });
  return networkFailure(error, request);
}

async function requestSession(): Promise<AddinAuthUser | null> {
  const url = `${API_BASE}/auth/session`;
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "include",
      cache: "no-store",
    });
  } catch (error) {
    throw sessionFetchFailure(error, { method: "GET", url });
  }
  if (response.status === 401) return null;
  if (!response.ok) {
    throw await responseError(response, undefined, "GET", "word.session");
  }
  const body = (await response.json()) as { user: AddinAuthUser };
  return body.user;
}

export function refreshSession(): Promise<AddinAuthUser | null> {
  if (!_sessionPromise) {
    _sessionPromise = requestSession()
      .catch((error: unknown) => {
        // The 401 handler (lib/sessionRefresh) classifies this throw as
        // "unreachable" and shows a connection notice, never the error
        // itself, so a fault behind it (a 5xx is already filed above; this
        // catches an unparseable body or a host error) is filed here.
        reportFault(error, { operation: "word.session" });
        throw error;
      })
      .finally(() => {
        _sessionPromise = null;
      });
  }
  return _sessionPromise.then((user) => {
    _user = user;
    _error = null;
    broadcast();
    return user;
  });
}

/**
 * Drop the pane's session state locally.
 *
 * Used when the backend has positively said this session is gone: there is
 * nothing left to log out, and leaving `_user` populated would keep the
 * chat UI on screen with nothing behind it. The pane then offers a retry.
 */
export function markSessionEnded(): void {
  if (_user === null) return;
  _user = null;
  _error = null;
  _loading = false;
  broadcast();
}

/** Ask the backend for the session again, showing the loading state meanwhile. */
export async function retrySession(): Promise<void> {
  _loading = true;
  _error = null;
  broadcast();
  try {
    await refreshSession();
  } catch (error) {
    _user = null;
    _error = reportFault(error, {
      action: "reach Pandian",
      fallback: "Couldn't reach Pandian. Try again.",
      operation: "word.session",
    }).message;
  } finally {
    _loading = false;
    broadcast();
  }
}

export function initialize(): void {
  if (_initialized) return;
  _initialized = true;
  void clearLegacyTokenStorage().then(() => retrySession());
}
