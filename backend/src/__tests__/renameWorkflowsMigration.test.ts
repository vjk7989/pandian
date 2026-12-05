import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// 20261205_01 renames the workflow catalog objects from the legacy product
// prefix to pandian_*. No database is available to unit tests (CI's
// schema-drift workflow applies the file for real), so these checks read the
// SQL statically: migration conventions, re-run guards, and that the rename
// logic maps every legacy identifier onto the name schema.sql uses.
//
// The old name is assembled at runtime so this file never contains it; see
// brandRename.test.ts, which scans every tracked file outside migrations.
const OLD = ["m", "i", "k", "e"].join("");
const NEW = "pandian";

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relative: string) =>
    readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");
const migrationsDir = "backend/migrations";
const migrations = readdirSync(path.join(repoRoot, migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

const FILE = "20261205_01_rename_pandian_workflows.sql";
const sql = read(`${migrationsDir}/${FILE}`);
const schema = read("backend/schema.sql");

// SQL with `--` comments removed (none of this file's string literals
// contain `--`).
const stripComments = (text: string) =>
    text
        .split("\n")
        .map((line) => line.replace(/--.*$/, ""))
        .join("\n");
const code = stripComments(sql);

// Top-level text with every $$-quoted body blanked out.
const topLevel = code.replace(/\$\$[\s\S]*?\$\$/g, "<body>");
const doBodies = [...code.matchAll(/do \$\$([\s\S]*?)\$\$;/g)].map((m) => m[1]);

// Emulates the migration's catalog filters and replace() call.
const likePrefixWorkflow = (name: string) => name.startsWith(`${OLD}_workflow`);
const renamed = (name: string) => name.split(OLD).join(NEW);

// Every lowercase legacy identifier that commit b064707c renamed in
// backend/schema.sql, by the catalog that holds it on an upgraded database.
const LEGACY = {
    tables: [`${OLD}_workflows`, `${OLD}_workflow_assets`],
    columns: [`${OLD}_workflow_id`],
    constraints: [
        `${OLD}_workflows_key_hash_unique`,
        `${OLD}_workflows_distribution_check`,
        `${OLD}_workflows_type_check`,
        `${OLD}_workflows_source_commit_check`,
        `${OLD}_workflows_content_hash_check`,
        `${OLD}_workflow_assets_name_unique`,
        `${OLD}_workflow_assets_hash_check`,
    ],
    indexes: [
        `${OLD}_workflows_active_key_idx`,
        `${OLD}_workflows_active_distribution_type_idx`,
        `${OLD}_workflows_active_pack_idx`,
    ],
    functions: [`replace_${OLD}_workflows`],
    gucs: [`${OLD}.departure_successor`, `${OLD}.departure_actor`],
};

describe(`${FILE}: migration conventions`, () => {
    it("starts with the migration-date header", () => {
        expect(sql.split("\n")[0]).toBe("-- Migration date: 2026-12-05");
    });

    it("uses the YYYYMMDD_NN_<name>.sql filename and the header's date", () => {
        expect(FILE).toMatch(/^\d{8}_\d{2}_[a-z0-9_]+\.sql$/);
        expect(FILE.slice(0, 8)).toBe("20261205");
    });

    it("is the only migration with its date and sequence", () => {
        expect(migrations.filter((f) => f.startsWith("20261205_01_"))).toEqual([
            FILE,
        ]);
    });

    it("uses the first unused sequence for its date", () => {
        const sameDay = migrations
            .filter((f) => f.startsWith("20261205_"))
            .map((f) => f.slice(9, 11))
            .sort();
        expect(sameDay[0]).toBe("01");
        expect(new Set(sameDay).size).toBe(sameDay.length);
    });

    it("sorts after every migration dated before it", () => {
        const at = migrations.indexOf(FILE);
        expect(at).toBeGreaterThan(-1);
        const earlier = migrations.filter((f) => f.slice(0, 8) < "20261205");
        expect(earlier.length).toBeGreaterThan(0);
        for (const f of earlier) expect(migrations.indexOf(f)).toBeLessThan(at);
        // Everything sorted after it is dated the same day or later.
        for (const f of migrations.slice(at + 1)) expect(f > FILE).toBe(true);
    });

    it("has no transaction control statements", () => {
        expect(code).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
        expect(code).not.toMatch(/\bstart\s+transaction\b/i);
    });

    it("runs inside migrate.sh's transaction (no no-transaction marker)", () => {
        expect(sql).not.toMatch(/migrate:no-transaction/);
        expect(code).not.toMatch(/\bconcurrently\b/i);
    });
});

describe(`${FILE}: schema.sql ledger`, () => {
    const start = schema.indexOf(
        "insert into public.schema_migrations (filename) values",
    );
    const ledger = schema
        .slice(start, schema.indexOf(";", start))
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("("))
        .map((l) => l.match(/^\('([^']+)'\),?$/)?.[1] ?? l);

    it("lists the migration exactly once, after every earlier-dated entry", () => {
        expect(ledger.filter((f) => f === FILE)).toHaveLength(1);
        const at = ledger.indexOf(FILE);
        for (const f of ledger.slice(0, at)) expect(f < FILE).toBe(true);
        for (const f of ledger.slice(at + 1)) expect(f > FILE).toBe(true);
    });

    it("stays sorted and unique", () => {
        expect(new Set(ledger).size).toBe(ledger.length);
        expect([...ledger].sort()).toEqual(ledger);
    });

    it("terminates the list with `on conflict (filename) do nothing;`", () => {
        const last = ledger[ledger.length - 1];
        expect(last).toMatch(/^\d{8}_\d{2}_[a-z0-9_]+\.sql$/);
        expect(schema).toContain(`  ('${last}')\non conflict (filename) do nothing;`);
        // Every other entry continues the list with a trailing comma.
        expect(schema).toContain(`  ('${FILE}')${FILE === last ? "\n" : ","}`);
    });
});

describe(`${FILE}: re-runnable`, () => {
    it("executes only DO blocks at top level", () => {
        const statements = topLevel
            .split(";")
            .map((s) => s.trim())
            .filter(Boolean);
        expect(statements.length).toBeGreaterThan(0);
        for (const s of statements) expect(s).toBe("do <body>");
        expect(doBodies).toHaveLength(statements.length);
    });

    it("never names a legacy object literally (it cannot rename unguarded)", () => {
        expect(code.toLowerCase()).not.toContain(OLD);
        expect(code).toMatch(/old_prefix text := 'mi' \|\| 'ke';/);
        expect(["mi", "ke"].join("")).toBe(OLD);
    });

    it("guards every rename on the new name being absent", () => {
        const lines = code.split("\n");
        const renameLines = lines
            .map((l, i) => [l, i] as const)
            .filter(([l]) => /\brename\b/i.test(l));
        // tables, columns, constraints, indexes, functions
        expect(renameLines).toHaveLength(5);
        for (const [, i] of renameLines) {
            const window = lines.slice(Math.max(0, i - 8), i + 1).join("\n");
            expect(window).toMatch(/execute format\('alter (table|index|function)/);
            expect(window).toMatch(
                /if (to_regclass\([^)]*replace\([\s\S]*\) is null|not exists \(|to_regprocedure\(replace\(r\.signature, old_prefix, 'pandian'\)\) is not null then\s+continue;)/,
            );
        }
    });

    it("finds the old objects from the catalog, so absence is a no-op", () => {
        const [rename] = doBodies;
        expect(rename).toMatch(/from pg_class c[\s\S]*relname like old_prefix \|\| '\\_workflow%'/);
        expect(rename).toMatch(/a\.attname = old_prefix \|\| '_workflow_id'/);
        expect(rename).toMatch(/con\.conname like old_prefix \|\| '\\_workflow%'/);
        expect(rename).toMatch(/i\.indexname like old_prefix \|\| '\\_workflow%'/);
    });

    it("escapes the LIKE underscore so only the exact prefix matches", () => {
        // An unescaped `_` would match any character.
        expect(code).not.toMatch(/like old_prefix \|\| '_workflow/);
    });

    it("renames functions in place with ALTER FUNCTION (owner, ACL and comment kept)", () => {
        const [rename] = doBodies;
        // The same pg_proc row is renamed; nothing is created under the new
        // name and nothing is dropped.
        expect(code).not.toMatch(/\bdrop\s+function\b/i);
        expect(code).not.toMatch(/\bdrop\b/i);
        expect(rename).toContain(
            "execute format('alter function %s rename to %I',\n        r.oid::regprocedure, replace(r.proname, old_prefix, 'pandian'));",
        );
        const nameBranch = rename.indexOf("if r.proname like '%' || old_prefix || '%' then");
        const guard = rename.indexOf(
            "if to_regprocedure(replace(r.signature, old_prefix, 'pandian')) is not null then\n        continue;",
        );
        const alter = rename.indexOf("alter function %s rename to");
        expect(nameBranch).toBeGreaterThan(-1);
        expect(nameBranch).toBeLessThan(guard);
        expect(guard).toBeLessThan(alter);
    });

    it("rewrites a body from pg_get_functiondef of the renamed oid, only when it mentions the prefix", () => {
        const [rename] = doBodies;
        const alter = rename.indexOf("alter function %s rename to");
        const bodyBranch = rename.indexOf("if r.body_has_prefix then");
        const rewrite = rename.indexOf(
            "execute replace(pg_get_functiondef(r.oid), old_prefix, 'pandian');",
        );
        expect(rename).toContain("p.prosrc like '%' || old_prefix || '%' as body_has_prefix");
        expect(alter).toBeGreaterThan(-1);
        // After the rename, so the definition already carries the new name and
        // CREATE OR REPLACE hits the same object instead of creating another.
        expect(alter).toBeLessThan(bodyBranch);
        expect(bodyBranch).toBeLessThan(rewrite);
        // No definition captured before the rename is executed.
        expect(rename).not.toMatch(/pg_get_functiondef\(p\.oid\)/);
        expect(rename).not.toMatch(/execute replace\(r\.def\b/);
        expect(rename.match(/pg_get_functiondef/g)).toHaveLength(1);
    });

    it("renames tables before columns, constraints, indexes and functions", () => {
        const [rename] = doBodies;
        const order = [
            "alter table public.%I rename to",
            "rename column",
            "rename constraint",
            "alter index public.%I rename to",
            "alter function %s rename to",
            "execute replace(pg_get_functiondef(r.oid)",
        ].map((needle) => rename.indexOf(needle));
        expect(order.every((i) => i > -1)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it("is a no-op on the final names (second run, fresh install)", () => {
        const finals = Object.values(LEGACY).flat().map(renamed);
        for (const name of finals) {
            expect(name.includes(OLD)).toBe(false);
            expect(likePrefixWorkflow(name)).toBe(false);
        }
    });

    it("quotes identifiers with %I and the regclass with %s", () => {
        const formats = [...code.matchAll(/format\('([^']*)'/g)].map((m) => m[1]);
        for (const f of formats) expect(f).not.toMatch(/%L/);
        expect(code).toContain("'alter table %s rename constraint %I to %I'");
    });
});

describe(`${FILE}: upgraded database matches schema.sql`, () => {
    const createsTable = (name: string) =>
        new RegExp(`create table if not exists public\\.${name} \\(`).test(schema);

    it("renames both catalog tables onto schema.sql's tables", () => {
        for (const t of LEGACY.tables) {
            expect(likePrefixWorkflow(t)).toBe(true);
            expect(createsTable(renamed(t))).toBe(true);
        }
        expect(createsTable(`${NEW}_workflows`)).toBe(true);
        expect(createsTable(`${NEW}_workflow_assets`)).toBe(true);
    });

    it("has no reference_files table: 20260901_03 renamed it to assets first", () => {
        // On upgraded databases the legacy reference_files table is renamed
        // to <prefix>_workflow_assets before this migration runs.
        expect(schema).not.toMatch(new RegExp(`${NEW}_workflow_reference_files`));
        const earlier = read(`${migrationsDir}/20260901_03_workflow_assets_as_documents.sql`);
        expect(earlier).toContain(
            `alter table public.${OLD}_workflow_reference_files\n      rename to ${OLD}_workflow_assets;`,
        );
        expect("20260901_03_workflow_assets_as_documents.sql" < FILE).toBe(true);
        // If it somehow survived, the table pattern still moves it off the old prefix.
        expect(likePrefixWorkflow(`${OLD}_workflow_reference_files`)).toBe(true);
    });

    it("renames the workflow foreign-key column", () => {
        expect(LEGACY.columns.map(renamed)).toEqual([`${NEW}_workflow_id`]);
        expect(code).toContain("rename column %I to pandian_workflow_id");
        expect(schema).toMatch(/\bpandian_workflow_id uuid not null\b/);
    });

    it("maps every named constraint and index onto schema.sql", () => {
        for (const name of [...LEGACY.constraints, ...LEGACY.indexes]) {
            expect(likePrefixWorkflow(name)).toBe(true);
            expect(schema).toMatch(new RegExp(`\\b${renamed(name)}\\b`));
        }
    });

    it("gives auto-named keys the names a fresh install generates", () => {
        // schema.sql declares these inline, so Postgres names them
        // <table>_pkey and <table>_<column>_fkey; replace() rewrites both
        // occurrences of the prefix.
        for (const [legacy, fresh] of [
            [`${OLD}_workflows_pkey`, `${NEW}_workflows_pkey`],
            [`${OLD}_workflow_assets_pkey`, `${NEW}_workflow_assets_pkey`],
            [
                `${OLD}_workflow_assets_${OLD}_workflow_id_fkey`,
                `${NEW}_workflow_assets_${NEW}_workflow_id_fkey`,
            ],
        ]) {
            expect(likePrefixWorkflow(legacy)).toBe(true);
            expect(renamed(legacy)).toBe(fresh);
        }
    });

    it("re-creates the catalog function under schema.sql's name and signature", () => {
        expect(LEGACY.functions.map(renamed)).toEqual(["replace_pandian_workflows"]);
        expect(schema).toMatch(
            /create or replace function public\.replace_pandian_workflows\(\n\s+p_source_commit text,\n\s+p_workflows jsonb\n\)/,
        );
    });

    it("moves the departure GUC names inside function bodies", () => {
        for (const guc of LEGACY.gucs) {
            expect(schema).toContain(`current_setting('${renamed(guc)}',true)`);
            expect(schema).toContain(`set_config('${renamed(guc)}'`);
        }
    });

    it("locks the renamed function down exactly as schema.sql does", () => {
        const sig = "public.replace_pandian_workflows(text, jsonb)";
        const revoke = `revoke all on function ${sig}\n  from public, anon, authenticated;`;
        const grant = `grant execute\n  on function ${sig}\n  to service_role;`;
        expect(schema).toContain(revoke);
        expect(schema).toContain(grant);
        const acl = doBodies[1];
        expect(acl).toContain(`to_regprocedure('${sig}') is not null`);
        expect(acl).toContain(`revoke all on function ${sig}\n      from public, anon, authenticated;`);
        expect(acl).toContain(`grant execute\n      on function ${sig}\n      to service_role;`);
    });

    it("never needs the legacy name for a function body schema.sql keeps", () => {
        const bodies = [...schema.matchAll(/as \$\$([\s\S]*?)\$\$/g)].map((m) => m[1]);
        expect(bodies.length).toBeGreaterThan(0);
        for (const body of bodies) expect(body.toLowerCase()).not.toContain(OLD);
    });

    it("rewrites no unrelated text: every lowercase legacy token is a known identifier", () => {
        // replace(def, prefix, 'pandian') rewrites every substring of a
        // function definition, so any other lowercase occurrence (a word
        // containing the prefix, a storage path, a string) would change too.
        const known = new Set([
            ...Object.values(LEGACY).flat(),
            `${OLD}_workflow_reference_files`,
            `${OLD}_workflow_reference_files_pkey`,
            `${OLD}_workflow_reference_files_name_unique`,
            `${OLD}_workflow_reference_files_hash_check`,
            `${OLD}_workflow_reference_files_${OLD}_workflow_id_fkey`,
            `${OLD}_workflow_assets_pkey`,
            `${OLD}_workflow_assets_${OLD}_workflow_id_fkey`,
        ]);
        const unknown: string[] = [];
        for (const f of migrations.filter((m) => m !== FILE)) {
            const text = stripComments(read(`${migrationsDir}/${f}`));
            for (const m of text.matchAll(new RegExp(`[a-z0-9_.]*${OLD}[a-z0-9_.]*`, "g"))) {
                const token = m[0].replace(/^public\./, "").replace(/\.$/, "");
                if (!known.has(token)) unknown.push(`${f}: ${token}`);
            }
        }
        expect(unknown).toEqual([]);
    });
});

describe(`${FILE}: shipped migrations untouched`, () => {
    const git = (args: string[]) => {
        try {
            return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
        } catch {
            return undefined;
        }
    };

    it("modifies, deletes or renames no tracked migration", () => {
        const status = git(["status", "--porcelain", "--", migrationsDir]);
        if (status === undefined) return; // not a git checkout
        const changed = status
            .split("\n")
            .filter(Boolean)
            .filter((l) => !l.startsWith("??") && !l.startsWith("A "));
        expect(changed).toEqual([]);
    });

    it("adds only this migration among untracked or staged migration files", () => {
        const status = git(["status", "--porcelain", "--", migrationsDir]);
        if (status === undefined) return;
        const added = status
            .split("\n")
            .filter((l) => l.startsWith("??") || l.startsWith("A "))
            .map((l) => l.slice(3).trim().replace(/^.*\//, ""));
        // Later-dated work in progress is not this change's concern.
        for (const f of added.filter((a) => a <= FILE)) expect(f).toBe(FILE);
    });
});
