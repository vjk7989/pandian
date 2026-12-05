import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Single-user local mode (ADR-7) hands DELETE /user/account an empty token
// (requireAuth sets res.locals.token = ""). Session revocation must then be
// skipped, not attempted with "".
vi.mock("../dataCleanup", () => ({
    deleteUserAccountData: vi.fn(async () => {}),
    listOrgsBlockingAccountDeletion: vi.fn(async () => []),
}));

import { deleteUserAccount } from "../deleteAccount";

const signOut = vi.fn(async () => ({ error: null }));
const db = {
    rpc: vi.fn(async () => ({ data: "job-1", error: null })),
    auth: { admin: { signOut, deleteUser: vi.fn() } },
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("DB_JOBS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("deleteUserAccount session revocation", () => {
    it("does not call admin signOut with the single-user empty token", async () => {
        await expect(
            deleteUserAccount(db as never, "local-id", "local@pandian.local", ""),
        ).resolves.toEqual({ ok: true });
        expect(signOut).not.toHaveBeenCalled();
    });

    it("does not call admin signOut with no token", async () => {
        await deleteUserAccount(db as never, "local-id", "local@pandian.local", undefined);
        expect(signOut).not.toHaveBeenCalled();
    });

    it("still revokes a real token (multi-user behaviour unchanged)", async () => {
        await deleteUserAccount(db as never, "u", "u@example.test", "real-token");
        expect(signOut).toHaveBeenCalledWith("real-token", "global");
    });
});
