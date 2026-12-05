import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureLocalUser, isSingleUser, resetLocalUserCache } from "../lib/localUser";

const mocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  getUser: vi.fn(),
}));
const localUser = { id: "local-id", email: "local@pandian.local" };
const db = {
  auth: { getUser: mocks.getUser, admin: { listUsers: mocks.listUsers, createUser: mocks.createUser } },
};
vi.mock("../lib/supabase", () => ({ createServerSupabase: () => db }));
import { requireAuth, requireMfaIfEnrolled } from "./auth";

function run(headers: Record<string, string> = {}) {
  const req = { headers, method: "GET", originalUrl: "/x", get: () => undefined } as unknown as Request;
  const res = { locals: {} as Record<string, unknown>, status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  return { req, res, next, go: () => requireAuth(req as never, res as unknown as Response, next) };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetLocalUserCache();
  mocks.listUsers.mockResolvedValue({ data: { users: [] }, error: null });
  mocks.createUser.mockResolvedValue({ data: { user: localUser }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("single-user mode", () => {
  it("requireAuth passes without credentials and sets the local user's locals", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const t = run();
    await t.go();
    expect(t.next).toHaveBeenCalledOnce();
    expect(t.res.locals).toMatchObject({ userId: "local-id", userEmail: "local@pandian.local" });
    expect(mocks.getUser).not.toHaveBeenCalled();
    await requireMfaIfEnrolled(t.req as never, t.res as unknown as Response, t.next);
    expect(t.next).toHaveBeenCalledTimes(2);
  });

  it("ensureLocalUser is idempotent", async () => {
    await ensureLocalUser(db as never);
    await ensureLocalUser(db as never);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
  });

  it("reuses an existing account instead of creating one", async () => {
    mocks.listUsers.mockResolvedValue({ data: { users: [localUser] }, error: null });
    await expect(ensureLocalUser(db as never)).resolves.toBe(localUser);
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("PANDIAN_SINGLE_USER=0 keeps the 401 behaviour", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const t = run({ authorization: "Bearer bad" });
    await t.go();
    expect(t.res.status).toHaveBeenCalledWith(401);
    expect(t.next).not.toHaveBeenCalled();
  });

  it.each([[undefined, true], ["", true], ["1", true], ["false", true], ["0", false]])(
    "PANDIAN_SINGLE_USER=%s -> %s",
    (value, expected) => {
      if (value === undefined) vi.stubEnv("PANDIAN_SINGLE_USER", undefined as never);
      else vi.stubEnv("PANDIAN_SINGLE_USER", value);
      expect(isSingleUser()).toBe(expected);
    },
  );
});
