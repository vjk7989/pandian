import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    getUserApiKeyStatus,
    getUserApiKeys,
    hasEnvApiKey,
    normalizeApiKeyProvider,
    saveUserApiKey,
} from "./store";

// Firecrawl's key is stored and read like the other web-search keys (AC5).
const ENV = ["FIRECRAWL_API_KEY", "FIRECRAWL_BASE_URL", "USER_API_KEYS_ENCRYPTION_SECRET"];
const CONNECTIONS = "user_indiankanoon_connections";
const noConnection = {
    select: () => ({
        eq: () => ({
            filter: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
            }),
        }),
    }),
};

function memoryDb() {
    const rows = new Map<string, Record<string, unknown>>();
    return {
        rows,
        db: {
            from: (table: string) =>
                table === CONNECTIONS
                    ? noConnection
                    : {
                          upsert: async (row: Record<string, unknown>) => {
                              const key = String(row.provider);
                              rows.set(key, { ...rows.get(key), ...row });
                              return { error: null };
                          },
                          delete: () => ({
                              eq: () => ({
                                  eq: async (_column: string, provider: string) => {
                                      rows.delete(provider);
                                      return { error: null };
                                  },
                              }),
                          }),
                          select: () => ({
                              eq: async () => ({ data: [...rows.values()], error: null }),
                          }),
                      },
        } as never,
    };
}

beforeEach(() => {
    for (const v of ENV) delete process.env[v];
    process.env.USER_API_KEYS_ENCRYPTION_SECRET = "test-secret";
});

afterEach(() => {
    for (const v of ENV) delete process.env[v];
});

describe("Firecrawl key storage", () => {
    it("is a known provider, case-sensitively", () => {
        expect(normalizeApiKeyProvider("firecrawl")).toBe("firecrawl");
        expect(normalizeApiKeyProvider("Firecrawl")).toBeNull();
        expect(normalizeApiKeyProvider("fire-crawl")).toBeNull();
    });

    it("reads FIRECRAWL_API_KEY, ignoring blank values", () => {
        expect(hasEnvApiKey("firecrawl")).toBe(false);
        process.env.FIRECRAWL_API_KEY = "   ";
        expect(hasEnvApiKey("firecrawl")).toBe(false);
        process.env.FIRECRAWL_API_KEY = "  fc-env  ";
        expect(hasEnvApiKey("firecrawl")).toBe(true);
    });

    it("FIRECRAWL_BASE_URL alone is not an API key", () => {
        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
        expect(hasEnvApiKey("firecrawl")).toBe(false);
    });

    it("uses the trimmed environment key, then a saved key over it, then the environment again", async () => {
        process.env.FIRECRAWL_API_KEY = "  fc-env  ";
        const { db, rows } = memoryDb();

        await expect(getUserApiKeys("user-1", db)).resolves.toMatchObject({
            firecrawl: "fc-env",
        });
        await expect(getUserApiKeyStatus("user-1", db)).resolves.toMatchObject({
            firecrawl: true,
            sources: { firecrawl: "env" },
        });

        await saveUserApiKey("user-1", "firecrawl", "fc-user", db);
        expect(rows.get("firecrawl")).not.toHaveProperty("encrypted_key", "fc-user");
        await expect(getUserApiKeys("user-1", db)).resolves.toMatchObject({
            firecrawl: "fc-user",
        });
        await expect(getUserApiKeyStatus("user-1", db)).resolves.toMatchObject({
            firecrawl: true,
            sources: { firecrawl: "user" },
        });

        await saveUserApiKey("user-1", "firecrawl", null, db);
        await expect(getUserApiKeys("user-1", db)).resolves.toMatchObject({
            firecrawl: "fc-env",
        });
    });

    it("says a self-hosted Firecrawl needs no key, only while no key exists", async () => {
        const { db } = memoryDb();
        // Hosted Firecrawl, no key: the flag stays off.
        expect(await getUserApiKeyStatus("user-1", db)).not.toHaveProperty("selfHostedFirecrawl");

        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
        await expect(getUserApiKeyStatus("user-1", db)).resolves.toMatchObject({
            firecrawl: false,
            selfHostedFirecrawl: true,
        });

        await saveUserApiKey("user-1", "firecrawl", "fc-user", db);
        expect(await getUserApiKeyStatus("user-1", db)).not.toHaveProperty("selfHostedFirecrawl");
        await saveUserApiKey("user-1", "firecrawl", null, db);

        process.env.FIRECRAWL_API_KEY = "fc-env";
        expect(await getUserApiKeyStatus("user-1", db)).not.toHaveProperty("selfHostedFirecrawl");
    });

    it("ignores a blank FIRECRAWL_BASE_URL", async () => {
        process.env.FIRECRAWL_BASE_URL = "   ";
        const { db } = memoryDb();
        expect(await getUserApiKeyStatus("user-1", db)).not.toHaveProperty("selfHostedFirecrawl");
    });

    it("reports no key and no source when nothing is configured", async () => {
        const { db } = memoryDb();

        const keys = await getUserApiKeys("user-1", db);
        expect(keys.firecrawl ?? null).toBeNull();
        await expect(getUserApiKeyStatus("user-1", db)).resolves.toMatchObject({
            firecrawl: false,
        });
    });
});
