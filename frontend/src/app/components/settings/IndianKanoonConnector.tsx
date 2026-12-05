"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Modal } from "@/app/components/modals/Modal";
import {
  type IndianKanoonConnectorStatus,
  deleteIndianKanoonConnectorToken,
  getIndianKanoonConnector,
  saveIndianKanoonConnectorToken,
  setIndianKanoonConnectorEnabled,
} from "@/app/lib/pandianApi";
import { ApiKeyField } from "./ApiKeyField";

export const INDIANKANOON_NAME = "Indian Kanoon";

export function IndianKanoonIcon() {
  return (
    <Image
      src="/icons/integrations/indiankanoon.svg"
      alt=""
      aria-hidden="true"
      width={20}
      height={20}
      unoptimized
      className="h-5 w-5 object-contain"
    />
  );
}

/**
 * Indian Kanoon as a connector in one workspace ("personal" or an
 * organization id; undefined is read as Personal). It is listed under
 * Installed while it is switched on and has a token (the user's own for this
 * workspace, or the organization's), or while the user has saved a token of
 * their own here; otherwise it is offered in Discover. The on/off switch and the user's own token are kept per
 * workspace; the token is managed in IndianKanoonTokenModal.
 *
 * Every action throws on failure, so the caller can route errors as it does
 * for the other connectors.
 */
export function useIndianKanoonConnector(workspace?: string) {
  const [status, setStatus] = useState<IndianKanoonConnectorStatus | null>(
    null,
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [optimisticEnabled, setOptimisticEnabled] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    let mounted = true;
    getIndianKanoonConnector(workspace)
      .then((next) => {
        if (!mounted) return;
        setStatus(next);
        setLoadFailed(false);
      })
      .catch(() => {
        if (mounted) setLoadFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, [workspace]);

  const setEnabled = useCallback(
    async (next: boolean) => {
      setOptimisticEnabled(next);
      setBusy(true);
      try {
        setStatus(await setIndianKanoonConnectorEnabled(next, workspace));
      } finally {
        // On failure, dropping the optimistic value puts the switch back.
        setBusy(false);
        setOptimisticEnabled(null);
      }
    },
    [workspace],
  );

  const saveToken = useCallback(
    async (token: string) => {
      setStatus(await saveIndianKanoonConnectorToken(token, workspace));
    },
    [workspace],
  );

  const deleteToken = useCallback(async () => {
    setStatus(await deleteIndianKanoonConnectorToken(workspace));
  }, [workspace]);

  return {
    status,
    loading: !status && !loadFailed,
    loadFailed,
    installed: status?.installed === true,
    enabled: optimisticEnabled ?? status?.enabled ?? true,
    busy,
    setEnabled,
    saveToken,
    deleteToken,
  };
}

export type IndianKanoonConnector = ReturnType<
  typeof useIndianKanoonConnector
>;

/**
 * Add (no token yet) or Manage (token saved) dialog: the token field, Save,
 * and Delete for a token the user saved themselves in this workspace. When
 * the organization supplies a token, the dialog says so. A saved token is
 * only ever shown as a mask.
 */
export function IndianKanoonTokenModal({
  open,
  onClose,
  connector,
  organizationName,
}: {
  open: boolean;
  onClose: () => void;
  connector: IndianKanoonConnector;
  /** The active organization's name, or null in Personal. */
  organizationName: string | null;
}) {
  if (!open) return null;
  const status = connector.status;
  const hasOwnToken = status?.ownToken === true;
  const organizationToken = status?.tokenSource === "org";

  return (
    <ApiKeyField
      variant="modal"
      label="Indian Kanoon API token"
      keyLabel={organizationToken ? "Your API token (optional)" : "API token"}
      hasSavedKey={hasOwnToken}
      onSave={async (value) => {
        // Saving a token also turns the connector on (server-side), as
        // adding every other connector does.
        await connector.saveToken(value.trim());
        onClose();
        return true;
      }}
      onRemove={async () => {
        await connector.deleteToken();
        onClose();
        return true;
      }}
      render={(fields, saveAction, removeAction) => (
        <Modal
          open
          onClose={onClose}
          breadcrumbs={["Connectors", INDIANKANOON_NAME]}
          size="sm"
          className="h-auto max-h-[calc(100vh-2rem)]"
          primaryAction={{ ...saveAction, variant: "blue" }}
          secondaryAction={
            removeAction
              ? { ...removeAction, label: "Delete", variant: "danger" }
              : undefined
          }
        >
          <div
            data-modal-scroll="vertical"
            className="min-h-0 min-w-0 space-y-4 overflow-y-auto pb-4"
          >
            {organizationToken && (
              <p className="text-sm break-words text-gray-500">
                {organizationName ?? "Your organization"} provides an
                Indian Kanoon token, so your own token is optional.
              </p>
            )}
            <p className="text-sm break-words text-gray-500">
              The Indian Kanoon API is paid per request. Get a token at{" "}
              <a
                href="https://api.indiankanoon.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                api.indiankanoon.org
              </a>
              .
            </p>
            <p className="text-sm break-words text-gray-500">
              Without a token, the assistant can still search indiankanoon.org
              through Firecrawl web search if a Firecrawl key or a self-hosted
              Firecrawl is set up in{" "}
              <Link href="/settings/features" className="font-medium text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                web search settings
              </Link>
              . Those results are less authoritative.
            </p>
            {fields}
          </div>
        </Modal>
      )}
    />
  );
}
