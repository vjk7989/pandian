import React from "react";
import { PillButtonUI as PillButton } from "@pandian/ui";

/**
 * What the pane shows when the backend's session check fails. There is no
 * sign-in: the only way forward is to ask again.
 */
export function SessionUnavailable({
  message,
  onRetry,
}: {
  message: string | null;
  onRetry: () => void;
}): React.ReactElement {
  return (
    <div
      role="alert"
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="text-sm font-medium text-foreground">Couldn&apos;t reach Pandian</p>
      <p className="break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {message || "Check that Pandian is running, then retry."}
      </p>
      <PillButton type="button" tone="black" size="normal" onClick={onRetry}>
        Retry
      </PillButton>
    </div>
  );
}
