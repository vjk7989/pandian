import { useCallback, useEffect, useState } from "react";
import {
  getSessionState,
  initialize,
  retrySession,
  subscribe,
  type AddinAuthUser,
} from "./session";

// ---------------------------------------------------------------------------
// Thin React binding over the shared session store (auth/session.ts), so the
// bare API client can share it; this hook just subscribes mounted components
// to it. There is no sign-in: the backend resolves every request to the local
// user, and a failed session check is only ever retried.
// ---------------------------------------------------------------------------

interface AuthState {
  user: AddinAuthUser | null;
  loading: boolean;
  error: string | null;
  retry: () => Promise<void>;
}

export function useAuth(): AuthState {
  // Counter-based forceUpdate: the session store, not local state, is the
  // source of truth — we just re-render when it broadcasts a change.
  const [, rerender] = useState(0);

  useEffect(() => {
    const unsubscribe = subscribe(() => rerender((n) => n + 1));
    initialize();
    return unsubscribe;
  }, []);

  const retry = useCallback(() => retrySession(), []);

  const { user, loading, error } = getSessionState();
  return { user, loading, error, retry };
}
