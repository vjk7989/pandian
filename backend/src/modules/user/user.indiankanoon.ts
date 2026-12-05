// Indian Kanoon as a connector, per workspace: the switch and the person's
// own token live in user_indiankanoon_connections (see lib/providerCredentials/store.ts);
// an organization's token comes from org_api_keys and is laid over theirs.

import type { IndianKanoonConnectorStatus } from "@pandian/contracts";
import type { ConnectorOwner } from "../../lib/connectorOwner";
import { indianKanoonBulkDataEnabled } from "../../lib/indiankanoon";
import {
    getEffectiveApiKeyStatus,
    getUserApiKeyStatus,
    loadIndianKanoonConnection,
    saveIndianKanoonConnection,
} from "../../lib/providerCredentials/index";
import type { Db } from "./user.shared";

export async function indianKanoonConnectorStatus(
    db: Db,
    owner: ConnectorOwner,
): Promise<IndianKanoonConnectorStatus> {
    const [connection, keys] = await Promise.all([
        loadIndianKanoonConnection(owner, db),
        owner.orgId
            ? getEffectiveApiKeyStatus(owner.userId, owner.orgId, db)
            : getUserApiKeyStatus(owner.userId, db),
    ]);
    const source = keys.indiankanoon ? keys.sources.indiankanoon : null;
    const tokenSource = source === "user" || source === "org" ? source : null;
    const bulkData = indianKanoonBulkDataEnabled();
    const ownToken = !!connection.token;
    return {
        enabled: connection.enabled,
        // Listed under Installed while it is on and lookups can run, or while
        // the user has a token of their own here to manage. Switched off with
        // nothing of theirs saved, it goes back to Discover: the bulk index or
        // the organization's token was never something they added.
        installed:
            ownToken || (connection.enabled && (!!tokenSource || bulkData)),
        ownToken,
        tokenSource,
        bulkData,
    };
}

export async function setIndianKanoonEnabled(
    db: Db,
    owner: ConnectorOwner,
    enabled: boolean,
): Promise<IndianKanoonConnectorStatus> {
    await saveIndianKanoonConnection(owner, { enabled }, db);
    return indianKanoonConnectorStatus(db, owner);
}

/**
 * Save or (with null) delete the person's own token for the workspace.
 * Saving one is a request to use it, so it also turns the switch on, as
 * adding any other connector does.
 */
export async function setIndianKanoonToken(
    db: Db,
    owner: ConnectorOwner,
    token: string | null,
): Promise<IndianKanoonConnectorStatus> {
    const value = token?.trim() || null;
    await saveIndianKanoonConnection(
        owner,
        value ? { token: value, enabled: true } : { token: null },
        db,
    );
    return indianKanoonConnectorStatus(db, owner);
}
