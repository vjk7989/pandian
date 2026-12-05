import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { WEB_SEARCH_BACKENDS } from "../lib/webSearch/settings";

// Firecrawl joins the web-search providers: migration 20261205_03 re-creates
// the provider checks of user_api_keys and org_api_keys as the previous list
// (20261205_02) plus 'firecrawl', and schema.sql carries the same final lists.
const repoRoot = path.resolve(__dirname, "../../..");
const read = (relative: string) =>
    readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

const FILE = "20261205_03_firecrawl_provider.sql";
const PREVIOUS = "20261205_02_indiankanoon_connector.sql";
const migration = read(`backend/migrations/${FILE}`);
const previous = read(`backend/migrations/${PREVIOUS}`);
const schema = read("backend/schema.sql");

const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, "");

/** The provider list in the `add constraint <name> check (provider in (...))` of a migration. */
function migrationList(sql: string, table: "user_api_keys" | "org_api_keys"): string[] {
    const re = new RegExp(
        `add constraint ${table}_provider_check\\s+check \\(provider in \\(([^)]*)\\)\\)`,
        "g",
    );
    const matches = [...stripComments(sql).matchAll(re)];
    expect(matches, `${table} provider check`).toHaveLength(1);
    return parseList(matches[0][1]);
}

function parseList(body: string): string[] {
    return [...body.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

/** The provider list in schema.sql's create table for the given table. */
function schemaList(table: "user_api_keys" | "org_api_keys"): string[] {
    const start = schema.indexOf(`create table if not exists public.${table} (`);
    expect(start, `${table} create table`).toBeGreaterThan(-1);
    const end = schema.indexOf("\n);", start);
    const block = schema.slice(start, end);
    const matches = [...block.matchAll(/check \(provider in \(([^)]*)\)\)/g)];
    expect(matches, `${table} provider check in schema.sql`).toHaveLength(1);
    return parseList(matches[0][1]);
}

const TABLES = ["user_api_keys", "org_api_keys"] as const;

describe(`migration ${FILE}`, () => {
    it("starts with the migration date header", () => {
        expect(migration.split("\n")[0]).toBe("-- Migration date: 2026-12-05");
    });

    it("does not manage its own transaction", () => {
        const sql = stripComments(migration).toLowerCase();
        expect(sql).not.toMatch(/\bbegin\s*;/);
        expect(sql).not.toMatch(/\bcommit\s*;/);
        expect(sql).not.toMatch(/\brollback\b/);
        expect(migration).not.toMatch(/migrate:no-transaction/);
    });

    it("drops each constraint with `if exists` before re-adding it (re-runnable)", () => {
        const sql = stripComments(migration);
        for (const table of TABLES) {
            const drop = sql.indexOf(
                `drop constraint if exists ${table}_provider_check;`,
            );
            const add = sql.indexOf(`add constraint ${table}_provider_check`);
            expect(drop, `${table} drop`).toBeGreaterThan(-1);
            expect(add, `${table} add`).toBeGreaterThan(drop);
        }
        // Every drop is guarded.
        expect(sql).not.toMatch(/drop (?:constraint|table|index|policy|function)(?! if exists)/);
    });

    it("touches only the two provider checks", () => {
        const statements = stripComments(migration)
            .split(";")
            .map((s) => s.trim())
            .filter(Boolean);
        expect(statements).toHaveLength(4);
        for (const statement of statements) {
            expect(statement).toMatch(
                /^alter table public\.(user|org)_api_keys\s+(drop constraint if exists|add constraint) (user|org)_api_keys_provider_check/,
            );
        }
        expect(migration).not.toMatch(/\b(delete|update|insert|truncate)\b/i);
    });

    it.each(TABLES)("%s: new list = previous list plus 'firecrawl', nothing dropped", (table) => {
        const before = migrationList(previous, table);
        const after = migrationList(migration, table);

        expect(before).not.toContain("firecrawl");
        expect(new Set(after)).toEqual(new Set([...before, "firecrawl"]));
        expect(after).toHaveLength(before.length + 1);
        expect(after.filter((p) => p === "firecrawl")).toHaveLength(1);
    });

    it("gives both tables the same list", () => {
        expect(migrationList(migration, "user_api_keys")).toEqual(
            migrationList(migration, "org_api_keys"),
        );
    });

    it.each(TABLES)("%s: allows every web-search backend", (table) => {
        const after = migrationList(migration, table);
        for (const backend of WEB_SEARCH_BACKENDS) expect(after).toContain(backend);
    });
});

describe("schema.sql after the Firecrawl migration", () => {
    it.each(TABLES)("%s: has the same final provider list as the migration", (table) => {
        expect(new Set(schemaList(table))).toEqual(new Set(migrationList(migration, table)));
        expect(schemaList(table)).toHaveLength(migrationList(migration, table).length);
    });

    it("lists the migration in the ledger exactly once, right after its predecessor", () => {
        const start = schema.indexOf(
            "insert into public.schema_migrations (filename) values",
        );
        const ledger = schema
            .slice(start, schema.indexOf(";", start))
            .split("\n")
            .map((line) => line.match(/^\s*\('([^']+)'\),?$/)?.[1])
            .filter((f): f is string => !!f);

        expect(ledger.filter((f) => f === FILE)).toHaveLength(1);
        expect(ledger.indexOf(FILE)).toBe(ledger.indexOf(PREVIOUS) + 1);
        expect(ledger).toEqual([...ledger].sort());
    });

    it("is the only migration numbered 20261205_03", () => {
        const sameSlot = readdirSync(path.join(repoRoot, "backend/migrations")).filter((f) =>
            f.startsWith("20261205_03_"),
        );
        expect(sameSlot).toEqual([FILE]);
    });
});
