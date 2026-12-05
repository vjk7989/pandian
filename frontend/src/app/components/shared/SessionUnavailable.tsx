"use client";

import { PillButtonUI } from "@pandian/ui";
import { useAuth } from "@/app/contexts/AuthContext";
import { EmptyState } from "@/app/components/ui/empty-state";
import { notifyError } from "@/app/lib/userFacingError";

/**
 * Single-user local mode has no login: the session endpoint always names the
 * local user, so no user means the check failed. Offer a retry; a retry that
 * fails again keeps this state and says why once.
 */
export function SessionUnavailable() {
    const { retrySession } = useAuth();
    const retry = async () => {
        try {
            await retrySession();
        } catch (error) {
            notifyError(error, {
                action: "check your session",
                dedupeKey: "session-unavailable",
            });
        }
    };
    return (
        <div className="flex min-h-dvh items-center justify-center bg-app-background p-6">
            <EmptyState
                title="Couldn't reach Pandian"
                description="Pandian's local service didn't answer. Check that it is running, then retry."
                action={
                    <PillButtonUI tone="black" onClick={() => void retry()}>
                        Retry
                    </PillButtonUI>
                }
            />
        </div>
    );
}
