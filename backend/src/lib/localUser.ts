import { randomBytes } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import type { Db } from "./supabase";

/**
 * Single-user local mode (ADR-7): the backend is the only client of its own
 * Supabase, so there is no login. It is on unless PANDIAN_SINGLE_USER is
 * exactly "0".
 */
export function isSingleUser(): boolean {
  return process.env.PANDIAN_SINGLE_USER !== "0";
}

export const LOCAL_USER_EMAIL = "local@pandian.local";

let cached: User | null = null;
let pending: Promise<User> | null = null;

/** Forget the cached user (tests only). */
export function resetLocalUserCache(): void {
  cached = null;
  pending = null;
}

async function findLocalUser(db: Db): Promise<User | null> {
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const hit = data.users.find((u) => u.email?.toLowerCase() === LOCAL_USER_EMAIL);
    if (hit) return hit;
    if (data.users.length < 1000) return null;
  }
}

async function createOrFind(db: Db): Promise<User> {
  const existing = await findLocalUser(db);
  if (existing) return existing;
  // Same admin call createFirstAccount makes: a confirmed account. The
  // password is random and never shown; nothing signs in with it.
  const { data, error } = await db.auth.admin.createUser({
    email: LOCAL_USER_EMAIL,
    password: randomBytes(32).toString("base64url"),
    email_confirm: true,
  });
  if (error || !data.user) {
    // A concurrent creator may have won the race.
    const raced = await findLocalUser(db);
    if (raced) return raced;
    throw error ?? new Error("local user creation returned no user");
  }
  return data.user;
}

/**
 * The one local account, created on first use and cached for the process.
 * Idempotent: an existing account is looked up, never recreated. Its profile
 * and organization rows come from the same database triggers every account
 * gets.
 */
export async function ensureLocalUser(db: Db): Promise<User> {
  if (cached) return cached;
  pending ??= createOrFind(db).then(
    (user) => (cached = user),
    (error) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}
