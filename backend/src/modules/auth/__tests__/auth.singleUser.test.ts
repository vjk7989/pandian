// GET /auth/session in single-user local mode (ADR-7), through the real
// requireAuth and publicAuthUser: no credentials, the local account answers.
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publicAuthUser } from "../../../lib/authSession";
import { LOCAL_USER_EMAIL, resetLocalUserCache } from "../../../lib/localUser";

const mocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  getUser: vi.fn(),
  cookieGetUser: vi.fn(),
}));
const localUser = {
  id: "local-id",
  email: LOCAL_USER_EMAIL,
  email_confirmed_at: "2026-12-05T00:00:00Z",
  app_metadata: { provider: "email" },
};
const db = {
  auth: {
    getUser: mocks.getUser,
    admin: { listUsers: mocks.listUsers, createUser: mocks.createUser },
  },
};
vi.mock("../../../lib/supabase", () => ({ createServerSupabase: () => db }));
vi.mock("../../../lib/authSession", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createRequestSupabase: () => ({ auth: { getUser: mocks.cookieGetUser } }),
}));
vi.mock("../../../lib/observability/sentry", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportError: vi.fn(() => "event-1"),
}));

import { authRouter } from "../auth.routes";

const app = express();
app.use(express.json());
app.use("/auth", authRouter);

beforeEach(() => {
  vi.clearAllMocks();
  resetLocalUserCache();
  mocks.listUsers.mockResolvedValue({ data: { users: [] }, error: null });
  mocks.createUser.mockResolvedValue({ data: { user: localUser }, error: null });
  mocks.cookieGetUser.mockResolvedValue({ data: { user: null }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /auth/session (AC4)", () => {
  it("returns the local user without any credentials in single-user mode", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app).get("/auth/session");
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({
      id: "local-id",
      email: LOCAL_USER_EMAIL,
      pendingEmail: null,
      createdWithGoogle: false,
    });
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.cookieGetUser).not.toHaveBeenCalled();
  });

  it("answers the same keys as the multi-user publicAuthUser shape", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app).get("/auth/session");
    const multiUserShape = publicAuthUser({
      id: "u",
      email: "u@example.test",
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: "2026-01-01T00:00:00Z",
    });
    expect(Object.keys(res.body.user).sort()).toEqual(Object.keys(multiUserShape).sort());
    expect(Object.keys(res.body).sort()).toEqual(["user"]);
  });

  it("returns the local user even with a bogus bearer token", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const res = await request(app)
      .get("/auth/session")
      .set("Authorization", "Bearer forged");
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe("local-id");
  });

  it("creates the local user once across several first sessions", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    const all = await Promise.all(
      Array.from({ length: 4 }, () => request(app).get("/auth/session")),
    );
    for (const res of all) expect(res.body.user.id).toBe("local-id");
    expect(mocks.createUser).toHaveBeenCalledTimes(1);
  });

  it("answers a safe 5xx without leaking the admin error when the local lookup fails", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "1");
    mocks.listUsers.mockResolvedValue({
      data: null,
      error: new Error("SECRET postgres://admin:pw@db"),
    });
    const res = await request(app).get("/auth/session");
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.status).toBeLessThan(600);
    expect(res.text).not.toMatch(/SECRET|postgres|admin:pw/);
    expect(res.body.user).toBeUndefined();
  });

  it("with PANDIAN_SINGLE_USER=0 a request without credentials is 401 (AC5)", async () => {
    vi.stubEnv("PANDIAN_SINGLE_USER", "0");
    const res = await request(app).get("/auth/session");
    expect(res.status).toBe(401);
    expect(res.body.user).toBeUndefined();
    expect(mocks.listUsers).not.toHaveBeenCalled();
  });
});
