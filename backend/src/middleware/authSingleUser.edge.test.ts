// Edge cases for single-user local mode (ADR-7): the local account lookup,
// its process cache and concurrency, env parsing, and how requireAuth /
// requireMfaIfEnrolled behave around it.
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_USER_EMAIL,
  ensureLocalUser,
  isSingleUser,
  resetLocalUserCache,
} from "../lib/localUser";

const mocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  getUser: vi.fn(),
  mfaAal: vi.fn(),
  from: vi.fn(),
  setCurrentUser: vi.fn(),
  reportError: vi.fn((..._args: unknown[]) => "event-1"),
  cookieGetUser: vi.fn(),
}));
const localUser = {
  id: "local-id",
  email: LOCAL_USER_EMAIL,
  email_confirmed_at: "2026-12-05T00:00:00Z",
};
const db = {
  auth: {
    getUser: mocks.getUser,
    mfa: { getAuthenticatorAssuranceLevel: mocks.mfaAal },
    admin: { listUsers: mocks.listUsers, createUser: mocks.createUser },
  },
  from: mocks.from,
};
vi.mock("../lib/supabase", () => ({ createServerSupabase: () => db }));
vi.mock("../lib/observability/sentry", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setCurrentUser: mocks.setCurrentUser,
  reportError: mocks.reportError,
}));
vi.mock("../lib/authSession", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // No cookie: the request client finds no session.
  createRequestSupabase: () => ({ auth: { getUser: mocks.cookieGetUser } }),
}));
import { requireAuth, requireMfaIfEnrolled } from "./auth";

function run(headers: Record<string, string> = {}) {
  const req = {
    headers,
    method: "GET",
    originalUrl: "/projects",
    get: () => undefined,
  } as unknown as Request;
  const res = {
    locals: {} as Record<string, unknown>,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const next = vi.fn();
  return {
    req,
    res,
    next,
    go: () => requireAuth(req as never, res as unknown as Response, next),
    mfa: () => requireMfaIfEnrolled(req as never, res as unknown as Response, next),
  };
}

const page = (users: unknown[]) => ({ data: { users }, error: null });
const filler = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `u${offset + i}`, email: `u${offset + i}@example.test` }));

beforeEach(() => {
  vi.clearAllMocks();
  resetLocalUserCache();
  mocks.listUsers.mockResolvedValue(page([]));
  mocks.createUser.mockResolvedValue({ data: { user: localUser }, error: null });
  mocks.cookieGetUser.mockResolvedValue({ data: { user: null }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("isSingleUser env parsing (AC1: only exactly \"0\" disables)", () => {
  it.each([
    ["0", false],
    ["0 ", true],
    [" 0", true],
    ["00", true],
    ["false", true],
    ["off", true],
    ["no", true],
    ["1", true],
    ["", true],
  ])("PANDIAN_SINGLE_USER=%j -> single-user %s", (value, expected) => {
    vi.stubEnv("PANDIAN_SINGLE_USER", value);
    expect(isSingleUser()).toBe(expected);
  });

  it("is on when the variable is absent", () => {
    const saved = process.env.PANDIAN_SINGLE_USER;
    delete process.env.PANDIAN_SINGLE_USER;
    try {
      expect(isSingleUser()).toBe(true);
    } finally {
      process.env.PANDIAN_SINGLE_USER = saved;
    }
  });

  it("the backend Vitest env runs the suite in multi-user mode (AC5)", () => {
    expect(process.env.PANDIAN_SINGLE_USER).toBe("0");
    expect(isSingleUser()).toBe(false);
  });
});

describe("ensureLocalUser (AC3)", () => {
  it("creates the account with a confirmed email and an unguessable random password", async () => {
    await ensureLocalUser(db as never);
    resetLocalUserCache();
    await ensureLocalUser(db as never);
    expect(mocks.createUser).toHaveBeenCalledTimes(2);
    const [first] = mocks.createUser.mock.calls[0] as [Record<string, unknown>];
    const [second] = mocks.createUser.mock.calls[1] as [Record<string, unknown>];
    expect(first).toMatchObject({ email: LOCAL_USER_EMAIL, email_confirm: true });
    expect(typeof first.password).toBe("string");
    // 32 random bytes in base64url: 43 characters, no fixed value.
    expect((first.password as string).length).toBeGreaterThanOrEqual(32);
    expect(first.password).not.toBe(second.password);
  });

  it("concurrent first calls create exactly one user and all resolve to it", async () => {
    let release!: () => void;
    mocks.listUsers.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve(page([])); }),
    );
    const calls = Array.from({ length: 8 }, () => ensureLocalUser(db as never));
    release();
    const users = await Promise.all(calls);
    expect(mocks.listUsers).toHaveBeenCalledTimes(1);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
    for (const u of users) expect(u).toBe(localUser);
  });

  it("concurrent first requests through requireAuth create one user and all pass", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const runs = Array.from({ length: 5 }, () => run());
    await Promise.all(runs.map((r) => r.go()));
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
    for (const r of runs) {
      expect(r.next).toHaveBeenCalledOnce();
      expect(r.res.locals.userId).toBe("local-id");
    }
  });

  it("falls back to a lookup when createUser loses an 'already exists' race", async () => {
    mocks.listUsers
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([localUser]));
    mocks.createUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthApiError", status: 422, message: "A user with this email address has already been registered" },
    });
    await expect(ensureLocalUser(db as never)).resolves.toBe(localUser);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
    expect(mocks.listUsers).toHaveBeenCalledTimes(2);
  });

  it("rethrows the createUser error when the fallback lookup still finds nobody", async () => {
    const error = { name: "AuthApiError", status: 500, message: "boom" };
    mocks.createUser.mockResolvedValue({ data: { user: null }, error });
    await expect(ensureLocalUser(db as never)).rejects.toBe(error);
  });

  it("throws when createUser returns neither user nor error", async () => {
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(ensureLocalUser(db as never)).rejects.toThrow(/no user/);
  });

  it("does not cache a failure: the next call retries", async () => {
    mocks.listUsers.mockResolvedValueOnce({ data: null, error: new Error("db down") });
    await expect(ensureLocalUser(db as never)).rejects.toThrow("db down");
    await expect(ensureLocalUser(db as never)).resolves.toBe(localUser);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
  });

  it("follows listUsers pages until it finds the local user", async () => {
    mocks.listUsers
      .mockResolvedValueOnce(page(filler(1000)))
      .mockResolvedValueOnce(page([...filler(10, 1000), localUser]));
    await expect(ensureLocalUser(db as never)).resolves.toBe(localUser);
    expect(mocks.listUsers).toHaveBeenNthCalledWith(1, { page: 1, perPage: 1000 });
    expect(mocks.listUsers).toHaveBeenNthCalledWith(2, { page: 2, perPage: 1000 });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("stops paging on a short page (999 users) and creates", async () => {
    mocks.listUsers.mockResolvedValueOnce(page(filler(999)));
    await ensureLocalUser(db as never);
    expect(mocks.listUsers).toHaveBeenCalledTimes(1);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
  });

  it("asks for the next page after a full page (1000) that is followed by an empty one", async () => {
    mocks.listUsers
      .mockResolvedValueOnce(page(filler(1000)))
      .mockResolvedValueOnce(page([]));
    await ensureLocalUser(db as never);
    expect(mocks.listUsers).toHaveBeenCalledTimes(2);
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
  });

  it("matches the existing account's email case-insensitively", async () => {
    const upper = { ...localUser, email: "LOCAL@Pandian.Local" };
    mocks.listUsers.mockResolvedValue(page([upper]));
    await expect(ensureLocalUser(db as never)).resolves.toBe(upper);
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("caches per process and looks up again after resetLocalUserCache", async () => {
    mocks.listUsers.mockResolvedValue(page([localUser]));
    await ensureLocalUser(db as never);
    await ensureLocalUser(db as never);
    expect(mocks.listUsers).toHaveBeenCalledTimes(1);
    resetLocalUserCache();
    await ensureLocalUser(db as never);
    expect(mocks.listUsers).toHaveBeenCalledTimes(2);
  });
});

describe("requireAuth in single-user mode (AC2)", () => {
  beforeEach(() => vi.stubEnv("PANDIAN_SINGLE_USER", "1"));

  it("sets exactly the success-path locals and the current-user context", async () => {
    const t = run();
    await t.go();
    expect(t.next).toHaveBeenCalledOnce();
    expect(t.res.status).not.toHaveBeenCalled();
    expect(t.res.locals).toEqual({ userId: "local-id", userEmail: LOCAL_USER_EMAIL, token: "" });
    expect(mocks.setCurrentUser).toHaveBeenCalledWith("local-id");
  });

  it("lower-cases the local email like the success path does", async () => {
    mocks.listUsers.mockResolvedValue(page([{ ...localUser, email: "Local@Pandian.LOCAL" }]));
    const t = run();
    await t.go();
    expect(t.res.locals.userEmail).toBe(LOCAL_USER_EMAIL);
  });

  it("a bogus Authorization header still resolves to the local user (no 401)", async () => {
    const t = run({ authorization: "Bearer not-a-real-token" });
    await t.go();
    expect(t.res.status).not.toHaveBeenCalled();
    expect(t.next).toHaveBeenCalledOnce();
    expect(t.res.locals.userId).toBe("local-id");
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("a bogus session cookie still resolves to the local user", async () => {
    const t = run({ cookie: "sb-access-token=garbage" });
    await t.go();
    expect(t.next).toHaveBeenCalledOnce();
    expect(t.res.locals.userId).toBe("local-id");
    expect(mocks.cookieGetUser).not.toHaveBeenCalled();
  });

  it("does not run the login-MFA preference lookup", async () => {
    const t = run();
    await t.go();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.mfaAal).not.toHaveBeenCalled();
  });

  it("an admin API failure answers a safe 5xx, leaks no raw text, and does not call next", async () => {
    mocks.listUsers.mockResolvedValue({
      data: null,
      error: new Error("SECRET connection string postgres://admin:pw@db"),
    });
    const t = run();
    await t.go();
    expect(t.next).not.toHaveBeenCalled();
    const status = t.res.status.mock.calls[0]?.[0] as number;
    expect(status).toBeGreaterThanOrEqual(500);
    expect(status).toBeLessThan(600);
    const body = JSON.stringify(t.res.json.mock.calls[0]?.[0]);
    expect(body).not.toMatch(/SECRET|postgres|admin:pw/);
    expect(t.res.locals.userId).toBeUndefined();
    expect(mocks.setCurrentUser).not.toHaveBeenCalled();
  });

  it("a thrown (not returned) admin error is handled the same way", async () => {
    mocks.listUsers.mockRejectedValue(new Error("SECRET socket hang up"));
    const t = run();
    await expect(t.go()).resolves.toBeUndefined();
    expect(t.next).not.toHaveBeenCalled();
    expect(t.res.status.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(t.res.json.mock.calls[0]?.[0])).not.toContain("SECRET");
  });

  it("a createUser failure answers a safe 5xx and does not call next", async () => {
    mocks.createUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthApiError", status: 500, message: "SECRET gotrue internals" },
    });
    const t = run();
    await t.go();
    expect(t.next).not.toHaveBeenCalled();
    expect(t.res.status.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(t.res.json.mock.calls[0]?.[0])).not.toContain("SECRET");
  });
});

describe("requireMfaIfEnrolled (AC2: MFA gates are no-ops)", () => {
  it("passes with no token in single-user mode without an assurance lookup", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const t = run();
    await t.mfa();
    expect(t.next).toHaveBeenCalledOnce();
    expect(t.res.status).not.toHaveBeenCalled();
    expect(mocks.mfaAal).not.toHaveBeenCalled();
  });

  it("still refuses a missing token with PANDIAN_SINGLE_USER=0 (AC5)", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    const t = run();
    await t.mfa();
    expect(t.next).not.toHaveBeenCalled();
    expect(t.res.status).toHaveBeenCalledWith(401);
  });
});

describe("multi-user mode is unchanged (AC5)", () => {
  beforeEach(() => vi.stubEnv("PANDIAN_SINGLE_USER", "0"));

  it("401 without any credentials and never touches the local user", async () => {
    const t = run();
    await t.go();
    expect(t.res.status).toHaveBeenCalledWith(401);
    expect(t.next).not.toHaveBeenCalled();
    expect(mocks.listUsers).not.toHaveBeenCalled();
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("a cached local user does not leak into multi-user requests", async () => {
    await ensureLocalUser(db as never);
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const t = run({ authorization: "Bearer bad" });
    await t.go();
    expect(t.res.status).toHaveBeenCalledWith(401);
    expect(t.res.locals.userId).toBeUndefined();
  });
});
