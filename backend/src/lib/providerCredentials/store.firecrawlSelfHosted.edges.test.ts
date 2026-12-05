import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    getApiKeyStatusFor,
    getEffectiveApiKeyStatus,
    getUserApiKeyStatus,
    orgKeyOwner,
    saveApiKeyFor,
    userKeyOwner,
} from "./store";

// Edge cases for the selfHostedFirecrawl flag on key status (W3): which
// FIRECRAWL_BASE_URL values raise it, which keys (user, org, env, disabled)
// suppress it, and that it never leaks onto another provider or changes the
// rest of the status.

type Row = Record<string, unknown>;

const KEY_COLUMN: Record<string, string> = {
    user_api_keys: "user_id",
    org_api_keys: "org_id",
};

function memoryDb(seed: { members?: Row[]; organizations?: Row[] } = {}) {
    const tables: Record<string, Row[]> = {
        user_api_keys: [],
        org_api_keys: [],
        org_members: seed.members ?? [],
        organizations: seed.organizations ?? [],
        user_indiankanoon_connections: [],
    };
    function query(table: string, mode: "select" | "delete") {
        const filters: [string, unknown][] = [];
        const matches = (row: Row) =>
            filters.every(([column, value]) => (row[column] ?? null) === value);
        const run = () => {
            const found = tables[table].filter(matches);
            if (mode === "delete")
                tables[table] = tables[table].filter((row) => !matches(row));
            return { data: found, error: null };
        };
        const builder = {
            is: () => builder,
            eq(column: string, value: unknown) {
                filters.push([column, value]);
                return builder;
            },
            filter(column: string, _op: string, value: unknown) {
                filters.push([column, value]);
                return builder;
            },
            async maybeSingle() {
                const result = run();
                return { data: result.data?.[0] ?? null, error: result.error };
            },
            then(
                resolve: (value: ReturnType<typeof run>) => unknown,
                reject?: (reason: unknown) => unknown,
            ) {
                return Promise.resolve(run()).then(resolve, reject);
            },
        };
        return builder;
    }
    const db = {
        from: (table: string) => ({
            select: () => query(table, "select"),
            delete: () => query(table, "delete"),
            upsert: async (row: Row) => {
                const owner = KEY_COLUMN[table];
                const index = tables[table].findIndex(
                    (existing) =>
                        existing[owner] === row[owner] &&
                        existing.provider === row.provider,
                );
                if (index >= 0)
                    tables[table][index] = { ...tables[table][index], ...row };
                else tables[table].push({ enabled: true, ...row });
                return { error: null };
            },
        }),
    };
    return { db: db as never, tables };
}

const USER = "user-1";
const ORG = "org-1";
const firm = () =>
    memoryDb({
        members: [{ org_id: ORG, user_id: USER }],
        organizations: [{ id: ORG }],
    });

const ENV = [
    "FIRECRAWL_API_KEY",
    "FIRECRAWL_BASE_URL",
    "BRAVE_API_KEY",
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
    "USER_API_KEYS_ENCRYPTION_SECRET",
];

beforeEach(() => {
    for (const name of ENV) delete process.env[name];
    process.env.USER_API_KEYS_ENCRYPTION_SECRET = "test-secret";
});

afterEach(() => {
    for (const name of ENV) delete process.env[name];
});

describe("FIRECRAWL_BASE_URL values", () => {
    it.each([
        ["padded with spaces", "  http://fc.local:3002  "],
        ["with a trailing slash", "http://fc.local:3002/"],
        ["with several trailing slashes", "https://fc.example.com///"],
    ])("a usable URL %s raises the flag", async (_label, value) => {
        process.env.FIRECRAWL_BASE_URL = value;
        await expect(
            getUserApiKeyStatus(USER, memoryDb().db),
        ).resolves.toMatchObject({ firecrawl: false, selfHostedFirecrawl: true });
    });

    it.each([
        ["empty", ""],
        ["spaces", "   "],
        ["tabs and newlines", "\t\n \r\n"],
    ])("a blank value (%s) does not", async (_label, value) => {
        process.env.FIRECRAWL_BASE_URL = value;
        expect(await getUserApiKeyStatus(USER, memoryDb().db)).not.toHaveProperty(
            "selfHostedFirecrawl",
        );
    });

    // Only a valid http(s) URL counts. The runtime (webSearch firecrawl.ts)
    // shares the check, so a bad value is hosted Firecrawl, which needs a key.
    it.each([
        ["not a URL", "not a url"],
        ["a scheme-less host", "fc.local:3002"],
        ["a disabling word", "false"],
        ["zero", "0"],
        ["another scheme", "ftp://fc.local"],
    ])("a non-URL value (%s) does not raise the flag", async (_label, value) => {
        process.env.FIRECRAWL_BASE_URL = value;
        expect(await getUserApiKeyStatus(USER, memoryDb().db)).not.toHaveProperty(
            "selfHostedFirecrawl",
        );
    });

    it("is read on every call, not cached at import", async () => {
        const { db } = memoryDb();
        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
        await expect(getUserApiKeyStatus(USER, db)).resolves.toMatchObject({
            selfHostedFirecrawl: true,
        });
        delete process.env.FIRECRAWL_BASE_URL;
        expect(await getUserApiKeyStatus(USER, db)).not.toHaveProperty(
            "selfHostedFirecrawl",
        );
    });
});

describe("keys that suppress the flag", () => {
    beforeEach(() => {
        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
    });

    it("an environment key does, a blank one does not", async () => {
        const { db } = memoryDb();
        process.env.FIRECRAWL_API_KEY = "fc-env";
        expect(await getUserApiKeyStatus(USER, db)).not.toHaveProperty(
            "selfHostedFirecrawl",
        );
        process.env.FIRECRAWL_API_KEY = "   ";
        await expect(getUserApiKeyStatus(USER, db)).resolves.toMatchObject({
            firecrawl: false,
            selfHostedFirecrawl: true,
        });
    });

    it("an organization's key does, in the organization's own status", async () => {
        const { db } = firm();
        await expect(
            getApiKeyStatusFor(orgKeyOwner(ORG), db),
        ).resolves.toMatchObject({ selfHostedFirecrawl: true });
        await saveApiKeyFor(orgKeyOwner(ORG), "firecrawl", "fc-org", db);
        const status = await getApiKeyStatusFor(orgKeyOwner(ORG), db);
        expect(status).toMatchObject({ firecrawl: true, sources: { firecrawl: "org" } });
        expect(status).not.toHaveProperty("selfHostedFirecrawl");
    });

    it("an organization's key with no member key does, in the member's effective status", async () => {
        const { db } = firm();
        await saveApiKeyFor(orgKeyOwner(ORG), "firecrawl", "fc-org", db);
        const status = await getEffectiveApiKeyStatus(USER, ORG, db);
        expect(status).toMatchObject({ firecrawl: true, sources: { firecrawl: "org" } });
        expect(status).not.toHaveProperty("selfHostedFirecrawl");
    });

    it("a member's personal key does not count inside the organization", async () => {
        // Effective status never layers personal keys, so the org still runs
        // the self-hosted Firecrawl keyless: the flag is right to stay.
        const { db } = firm();
        await saveApiKeyFor(userKeyOwner(USER), "firecrawl", "fc-mine", db);
        await expect(getEffectiveApiKeyStatus(USER, ORG, db)).resolves.toMatchObject({
            firecrawl: false,
            selfHostedFirecrawl: true,
        });
        expect(await getUserApiKeyStatus(USER, db)).not.toHaveProperty(
            "selfHostedFirecrawl",
        );
    });

    it("a non-member's effective status falls back to their own, flag included", async () => {
        const { db } = memoryDb();
        await expect(getEffectiveApiKeyStatus(USER, ORG, db)).resolves.toMatchObject({
            selfHostedFirecrawl: true,
        });
    });

    it("a switched-off saved key does not: the flag and the saved key coexist", async () => {
        // The UI (WebSearchSection) then hides that saved key behind the
        // self-hosted line; see WebSearchSection.firecrawl.edges.test.tsx.
        const { db, tables } = firm();
        await saveApiKeyFor(userKeyOwner(USER), "firecrawl", "fc-mine", db);
        tables.user_api_keys[0].enabled = false;
        await expect(getUserApiKeyStatus(USER, db)).resolves.toMatchObject({
            firecrawl: false,
            sources: { firecrawl: "user" },
            enabled: { firecrawl: false },
            selfHostedFirecrawl: true,
        });
    });
});

describe("the flag's reach", () => {
    it("appears on Firecrawl alone, whatever the other search keys", async () => {
        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
        const { db } = firm();
        await saveApiKeyFor(userKeyOwner(USER), "brave", "brave-key", db);
        const status = await getUserApiKeyStatus(USER, db);
        expect(status).toMatchObject({
            brave: true,
            tavily: false,
            firecrawl: false,
            selfHostedFirecrawl: true,
        });
        const flags = Object.keys(status).filter((key) => /selfHosted/i.test(key));
        expect(flags).toEqual(["selfHostedFirecrawl"]);
        expect(status.sources).not.toHaveProperty("selfHostedFirecrawl");
        expect(status.enabled).not.toHaveProperty("selfHostedFirecrawl");
    });

    it.each([
        ["a person", (db: never) => getUserApiKeyStatus(USER, db)],
        ["an organization", (db: never) => getApiKeyStatusFor(orgKeyOwner(ORG), db)],
        ["a member", (db: never) => getEffectiveApiKeyStatus(USER, ORG, db)],
    ])("leaves the rest of %s's status exactly as it was", async (_label, read) => {
        const { db } = firm();
        await saveApiKeyFor(userKeyOwner(USER), "tavily", "tv-mine", db);
        await saveApiKeyFor(orgKeyOwner(ORG), "brave", "brave-org", db);
        const plain = await read(db);
        process.env.FIRECRAWL_BASE_URL = "http://fc.local:3002";
        const flagged = await read(db);

        expect(plain).not.toHaveProperty("selfHostedFirecrawl");
        const { selfHostedFirecrawl, ...rest } = flagged;
        expect(selfHostedFirecrawl).toBe(true);
        expect(rest).toEqual(plain);
        expect(Object.keys(flagged).sort()).toEqual(
            [...Object.keys(plain), "selfHostedFirecrawl"].sort(),
        );
    });

    it("is only ever true when present, never false", async () => {
        const { db } = memoryDb();
        for (const value of [undefined, "", "http://fc.local:3002"]) {
            if (value === undefined) delete process.env.FIRECRAWL_BASE_URL;
            else process.env.FIRECRAWL_BASE_URL = value;
            const status = await getUserApiKeyStatus(USER, db);
            expect([undefined, true]).toContain(status.selfHostedFirecrawl);
        }
    });
});
