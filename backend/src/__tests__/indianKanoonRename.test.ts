import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The US case-law connector was renamed to Indian Kanoon. These checks keep
// the old connector name out of tracked paths and source, and keep the
// renamed wire identifiers (chat tool names, the settings route and the
// api-key provider value) consistent between backend, contracts, schema and
// frontend.
//
// The old name is assembled at runtime so this file never contains it
// itself: once tracked, it is scanned like every other file.
const OLD = ["court", "listener"].join("");
const OLD_UPPER = OLD.toUpperCase();
const OLD_RE = new RegExp(OLD, "i");

const repoRoot = path.resolve(__dirname, "../../..");
const abs = (relative: string) => path.join(repoRoot, relative);
const read = (relative: string) =>
    readFileSync(abs(relative), "utf8").replace(/\r\n/g, "\n");

// Index paths, always forward-slashed (Windows-safe).
const trackedFiles: string[] = execFileSync(
    "git",
    ["-c", "core.quotepath=off", "ls-files", "-z"],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
    .split("\0")
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, "/"));

// Shipped migrations are immutable and keep their historical names.
const isMigration = (file: string) => file.startsWith("backend/migrations/");

/**
 * References to the old name that are still allowed outside
 * backend/migrations/**. They are real external or persisted names that the
 * rename deliberately left alone. Later tasks (C1/R4) remove most of them:
 * delete the entry in the same change, and the "every entry is still used"
 * test below fails until stale entries are removed.
 */
const INDIANKANOON_RENAME_PENDING_ALLOWLIST: ReadonlyArray<{
    name: string;
    re: RegExp;
}> = [
    // US bulk tables and their indexes (schema.sql + code using them).
    { name: "citation index table", re: new RegExp(`\\b${OLD}_citation_index\\b`, "gi") },
    {
        name: "opinion cluster index table",
        re: new RegExp(`\\b${OLD}_opinion_cluster_index\\b`, "gi"),
    },
    // The upstream API and storage hosts (any subdomain).
    { name: "upstream hosts", re: new RegExp(`(?:[a-z0-9-]+\\.)*${OLD}\\.com`, "gi") },
    // Deployment env flag for the bulk data path.
    { name: "bulk data env flag", re: new RegExp(`\\b${OLD_UPPER}_BULK_DATA_ENABLED\\b`, "g") },
    // Object-storage prefix of the bulk opinions.
    { name: "bulk storage prefix", re: new RegExp(`${OLD}/opinions/by-cluster`, "g") },
    // The two shipped migration filenames in schema.sql's ledger.
    {
        name: "bulk indexes migration filename",
        re: new RegExp(`20260523_${OLD}_bulk_indexes\\.sql`, "g"),
    },
    {
        name: "api key provider migration filename",
        re: new RegExp(`20260528_01_add_${OLD}_user_api_key_provider\\.sql`, "g"),
    },
];

const isBinary = (buf: Buffer) =>
    buf.subarray(0, Math.min(buf.length, 8000)).includes(0);

const scrubAllowed = (text: string) =>
    INDIANKANOON_RENAME_PENDING_ALLOWLIST.reduce(
        (out, { re }) => out.replace(re, ""),
        text,
    );

let textCache: Map<string, string> | undefined;
function trackedTexts(): Map<string, string> {
    if (textCache) return textCache;
    textCache = new Map();
    for (const file of trackedFiles) {
        if (isMigration(file)) continue;
        const full = abs(file);
        if (!existsSync(full)) continue;
        const buf = readFileSync(full);
        if (!isBinary(buf)) textCache.set(file, buf.toString("utf8"));
    }
    return textCache;
}

function offendingLines(file: string, text: string, re: RegExp): string[] {
    const hits: string[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]))
            hits.push(`${file}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
    }
    return hits;
}

const ledger = (schema: string) => {
    const start = schema.indexOf("insert into public.schema_migrations");
    return [...schema.slice(start).matchAll(/\('([^']+\.sql)'\)/g)].map((m) => m[1]);
};

describe("Indian Kanoon rename: allowlist mechanics", () => {
    it("scrubs every allowlisted form and nothing else", () => {
        const allowed = [
            `public.${OLD}_citation_index`,
            `public.${OLD}_opinion_cluster_index`,
            `https://www.${OLD}.com/api/rest/v4`,
            `https://storage.${OLD}.com`,
            `${OLD_UPPER}_BULK_DATA_ENABLED=false`,
            `${OLD}/opinions/by-cluster/123.json`,
            `('20260523_${OLD}_bulk_indexes.sql')`,
            `('20260528_01_add_${OLD}_user_api_key_provider.sql')`,
        ];
        for (const line of allowed) expect(OLD_RE.test(scrubAllowed(line)), line).toBe(false);

        const rejected = [
            OLD,
            ["Court", "Listener"].join(""),
            `${OLD_UPPER}_API_KEY`,
            `user_${OLD}_connections`,
            `/user/integrations/${OLD}`,
            // Removed by R4 together with the US bulk tables.
            `${OLD}_citation_lookup_idx`,
            `${OLD}_citation_cluster_idx`,
            `${OLD}_search_case_law`,
            `${OLD}_citation_index_v2`,
            `${OLD}.org`,
            `${OLD}/opinions/other`,
            `20260601_${OLD}_new.sql`,
        ];
        for (const line of rejected) expect(OLD_RE.test(scrubAllowed(line)), line).toBe(true);
    });

    it("empty text has nothing to report", () => {
        expect(scrubAllowed("")).toBe("");
        expect(offendingLines("x", "", OLD_RE)).toEqual([]);
    });
});

describe("Indian Kanoon rename: tracked files", () => {
    it("lists tracked files", () => {
        expect(trackedFiles.length).toBeGreaterThan(100);
    });

    it("no tracked path outside backend/migrations contains the old name", () => {
        const bad = trackedFiles.filter((f) => OLD_RE.test(f) && !isMigration(f));
        expect(bad, "rename these paths (git mv)").toEqual([]);
    });

    it("the only old-named migrations are the two shipped files in the schema ledger", () => {
        const onDisk = readdirSync(abs("backend/migrations")).filter((f) => OLD_RE.test(f));
        const inLedger = ledger(read("backend/schema.sql")).filter((f) => OLD_RE.test(f));
        expect(onDisk.sort()).toEqual([
            `20260523_${OLD}_bulk_indexes.sql`,
            `20260528_01_add_${OLD}_user_api_key_provider.sql`,
        ]);
        expect(inLedger.sort()).toEqual(onDisk.sort());
    });

    it("no tracked text file contains the old name outside the allowlist", () => {
        const hits: string[] = [];
        for (const [file, text] of trackedTexts()) {
            if (!OLD_RE.test(text)) continue;
            hits.push(
                ...text
                    .split(/\r?\n/)
                    .map((line, i) => ({ line, i }))
                    .filter(({ line }) => OLD_RE.test(scrubAllowed(line)))
                    .map(({ line, i }) => `${file}:${i + 1}: ${line.trim().slice(0, 160)}`),
            );
        }
        expect(hits, "rename these references to Indian Kanoon").toEqual([]);
    }, 30000);

    it("every allowlist entry is still used (shrink the allowlist when it is not)", () => {
        const texts = [...trackedTexts().values()];
        const stale = INDIANKANOON_RENAME_PENDING_ALLOWLIST.filter(({ re }) =>
            !texts.some((t) => {
                re.lastIndex = 0;
                return re.test(t);
            }),
        ).map(({ name }) => name);
        expect(stale, "remove these entries from the allowlist").toEqual([]);
    }, 30000);
});

describe("Indian Kanoon rename: spelling", () => {
    // Prose is "Indian Kanoon"; identifiers are IndianKanoon, indianKanoon,
    // indiankanoon or INDIANKANOON. Anything else is a typo of the rename.
    const MISSPELLED =
        /\bIndian[-_]Kanoon\b|\bIndian\s+kanoon\b|\bindian\s+Kanoon\b|\bIndiankanoon\b|\bindian[-_ ]kanoon\b|\bINDIAN[-_ ]KANOON\b|\bIndian {2,}Kanoon\b/;

    it("rejects misspellings and accepts the canonical forms", () => {
        for (const bad of [
            "Indian-Kanoon",
            "Indian_Kanoon",
            "Indian kanoon",
            "indian Kanoon",
            "Indiankanoon",
            "indian_kanoon",
            "indian-kanoon",
            "INDIAN_KANOON",
            "Indian  Kanoon",
        ])
            expect(MISSPELLED.test(bad), bad).toBe(true);
        for (const good of [
            "Indian Kanoon",
            "IndianKanoonConnector",
            "indianKanoonTools",
            "user_indiankanoon_connections",
            "INDIANKANOON_TOOL_NAMES",
        ])
            expect(MISSPELLED.test(good), good).toBe(false);
    });

    it("no tracked text file misspells the new name", () => {
        const hits: string[] = [];
        for (const [file, text] of trackedTexts()) {
            if (file === "backend/src/__tests__/indianKanoonRename.test.ts") continue;
            if (!/kanoon/i.test(text)) continue;
            hits.push(...offendingLines(file, text, MISSPELLED));
        }
        expect(hits, "use 'Indian Kanoon' in prose and IndianKanoon in identifiers").toEqual([]);
    }, 30000);

    it("the settings connector shows 'Indian Kanoon' to the user", () => {
        const src = read("frontend/src/app/components/settings/IndianKanoonConnector.tsx");
        expect(src).toMatch(/INDIANKANOON_NAME\s*=\s*"Indian Kanoon"/);
    });
});

describe("Indian Kanoon rename: wire consistency", () => {
    const toolsSrc = read("backend/src/modules/chat/engine/tools/indianKanoonTools.ts");
    const toolNamesBlock = /INDIANKANOON_TOOL_NAMES\s*=\s*\{([\s\S]*?)\}\s*as const/.exec(toolsSrc);
    const toolNames = toolNamesBlock
        ? [...toolNamesBlock[1].matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1])
        : [];

    it("backend declares the five indiankanoon_* tool names", () => {
        expect(toolNames.sort()).toEqual(
            [
                "indiankanoon_find_in_case",
                "indiankanoon_get_cases",
                "indiankanoon_read_case",
                "indiankanoon_search_case_law",
                "indiankanoon_verify_citations",
            ].sort(),
        );
    });

    it("contracts IndianKanoonToolEvent types equal the backend tool names", () => {
        const contracts = read("packages/contracts/index.d.ts");
        const start = contracts.indexOf("export type IndianKanoonToolEvent");
        expect(start).toBeGreaterThanOrEqual(0);
        const end = contracts.indexOf("\nexport ", start + 1);
        const block = contracts.slice(start, end < 0 ? undefined : end);
        const types = [...block.matchAll(/type:\s*"([^"]+)"/g)].map((m) => m[1]);
        expect([...new Set(types)].sort()).toEqual([...toolNames].sort());
    });

    it.each([
        "frontend/src/app/components/shared/types.ts",
        "frontend/src/app/components/assistant/message/eventUtils.ts",
        "frontend/src/app/lib/assistantTurnStream.ts",
    ])("%s handles every backend tool name", (file) => {
        const src = read(file);
        const missing = toolNames.filter((n) => !src.includes(`"${n}"`));
        expect(missing).toEqual([]);
    });

    it("every *_start event the backend emits is handled by the frontend stream", () => {
        const dispatcher = read("backend/src/modules/chat/engine/tools/toolDispatcher.ts");
        const emitted = [
            ...new Set(
                [...dispatcher.matchAll(/type:\s*"(indiankanoon_[a-z_]+_start)"/g)].map((m) => m[1]),
            ),
        ];
        expect(emitted.length).toBeGreaterThan(0);
        const stream = read("frontend/src/app/lib/assistantTurnStream.ts");
        expect(emitted.filter((t) => !stream.includes(`"${t}"`))).toEqual([]);
        // Each start event belongs to a declared tool.
        expect(emitted.filter((t) => !toolNames.includes(t.replace(/_start$/, "")))).toEqual([]);
    });

    it("the frontend settings routes exist on the backend user router", () => {
        expect(read("backend/src/app.ts")).toMatch(/app\.use\(\s*"\/user"\s*,\s*userRouter\s*\)/);

        const routes = read("backend/src/modules/user/user.routes.ts");
        const backend = new Set(
            [
                ...routes.matchAll(
                    /userRouter\.(get|patch|put|delete|post)\(\s*"(\/integrations\/indiankanoon[^"]*)"/g,
                ),
            ].map((m) => `${m[1].toUpperCase()} /user${m[2]}`),
        );

        const api = read("frontend/src/app/lib/pandianApi.ts");
        const frontend: string[] = [];
        const callRe = /"(\/user\/integrations\/indiankanoon[^"]*)"/g;
        for (const m of api.matchAll(callRe)) {
            const tail = api.slice(m.index!, m.index! + 400);
            // The request options end with the enclosing function.
            const end = tail.indexOf("\n}");
            const window = end < 0 ? tail : tail.slice(0, end);
            const method = /method:\s*"([A-Z]+)"/.exec(window)?.[1] ?? "GET";
            frontend.push(`${method} ${m[1]}`);
        }
        expect(frontend.length).toBeGreaterThan(0);
        expect(frontend.filter((r) => !backend.has(r))).toEqual([]);
        expect(backend.has("GET /user/integrations/indiankanoon")).toBe(true);
    });

    it("the 'indiankanoon' api-key provider is consistent across backend, schema and frontend", () => {
        const union = (src: string) => {
            const m = /export type ApiKeyProvider\s*=([\s\S]*?);/.exec(src);
            return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
        };
        expect(union(read("backend/src/lib/providerCredentials/types.ts"))).toContain("indiankanoon");
        expect(union(read("frontend/src/app/lib/pandianApi.ts"))).toContain("indiankanoon");
        expect(read("backend/src/lib/providerCredentials/store.ts")).toMatch(/"indiankanoon"/);

        const frontendList = /API_KEY_PROVIDERS[^=]*=\s*\[([\s\S]*?)\]/.exec(
            read("frontend/src/app/lib/apiKeyState.ts"),
        );
        const frontendProviders = frontendList
            ? [...frontendList[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
            : [];
        expect(frontendProviders).toContain("indiankanoon");

        const schema = read("backend/schema.sql");
        // The api-key provider checks (connector tables have their own).
        const checks = [...schema.matchAll(/check \(provider in \(([^)]*)\)\)/g)]
            .map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort())
            .filter((list) => list.includes("claude"));
        expect(checks.length).toBeGreaterThanOrEqual(2);
        for (const list of checks) {
            expect(list).toContain("indiankanoon");
            expect(list.some((p) => OLD_RE.test(p))).toBe(false);
            expect(list).toEqual([...frontendProviders].sort());
        }
    });

    it("every indiankanoon object in schema.sql is introduced by a migration", () => {
        // schema.sql is the fresh-install shape; an existing deployment only
        // gets renamed tables, constraints and provider values through
        // backend/migrations/.
        const schema = read("backend/schema.sql");
        const idents = [
            ...new Set([...schema.matchAll(/\b[a-z_]*indiankanoon[a-z_]*\b/g)].map((m) => m[0])),
        ];
        expect(idents.length).toBeGreaterThan(0);
        const migrations = readdirSync(abs("backend/migrations"))
            .filter((f) => f.endsWith(".sql"))
            .map((f) => readFileSync(path.join(abs("backend/migrations"), f), "utf8"))
            .join("\n");
        const missing = idents.filter((id) => !migrations.includes(id));
        expect(missing, "add a migration that renames these on existing databases").toEqual([]);
    });
});
