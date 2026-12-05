// Telemetry is opt-in (ADR-18): no Sentry DSN, organization or project of
// the original product ships anywhere in the repository, every example
// leaves the DSN empty, and publishing images needs no Sentry configuration:
// with none, the workflow bakes no DSN, uploads no source maps and creates
// no release. See docs/observability.md and .github/workflows/publish-images.yml.
//
// Identifiers being guarded against are assembled at runtime so this file,
// once tracked, does not trip its own scan.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse as parseDotenv } from "dotenv";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relative: string) =>
    readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

// Tracked files plus new, not-ignored ones, so an uncommitted change is
// scanned too.
const files: string[] = execFileSync(
    "git",
    ["-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
    .split("\0")
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, "/"));

const isBinary = (buf: Buffer) => buf.subarray(0, Math.min(buf.length, 8000)).includes(0);
const INTEGRITY_HASH = /sha(?:1|256|384|512)-[A-Za-z0-9+/=]+/g;

let texts: Map<string, string> | undefined;
function allTexts(): Map<string, string> {
    if (texts) return texts;
    texts = new Map();
    for (const file of [...new Set(files)]) {
        // Shipped migrations are immutable and carry no telemetry settings.
        if (file.startsWith("backend/migrations/")) continue;
        const full = path.join(repoRoot, file);
        if (!existsSync(full)) continue;
        const buf = readFileSync(full);
        if (!isBinary(buf)) texts.set(file, buf.toString("utf8").replace(INTEGRITY_HASH, ""));
    }
    return texts;
}

const isDoc = (file: string) => file.startsWith("docs/") || /(^|\/)[^/]*\.md$/i.test(file);

// The original product's Sentry organization id and project ids, and the
// constant that carried them.
const OLD_ORG_ID = ["4512288", "166510592"].join("");
const OLD_PROJECT_IDS = ["204718080", "207798272", "210812928"].map((tail) => `4512288${tail}`);
const OLD_DSN_KEYS = [["d0d66029", "ed78"], ["fa97921a", "f9f3"], ["2b900288", "7653"]].map((parts) => parts.join(""));
const OLD_CONSTANT = ["PANDIAN", "SENTRY", "DSN"].join("_");
const OLD_BRAND = ["m", "i", "k", "e"].join("");

type Hit = { file: string; line: number; text: string };
function scan(pattern: RegExp, include: (file: string) => boolean, allow?: (before: string, match: string) => boolean): Hit[] {
    const hits: Hit[] = [];
    for (const [file, text] of allTexts()) {
        if (!include(file)) continue;
        for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))) {
            const index = match.index ?? 0;
            if (allow?.(text.slice(Math.max(0, index - 40), index), match[0])) continue;
            const line = text.slice(0, index).split("\n").length;
            hits.push({ file, line, text: text.split("\n")[line - 1].trim().slice(0, 160) });
        }
    }
    return hits;
}

describe("no original-product Sentry identity anywhere", () => {
    it("has no real Sentry ingest host (documentation placeholders such as <org>.ingest are allowed)", () => {
        const hits = scan(
            /[\w.-]*ingest(?:\.[a-z]{2,})?\.sentry\.io/i,
            () => true,
            (before, match) => match.startsWith(".") ? /<[\w-]+>$/.test(before) : /<[\w-]+>\.$/.test(before),
        );
        expect(hits).toEqual([]);
    });

    it("has no organization-ingest DSN of the form @o<digits>.ingest", () => {
        expect(scan(/@o\d+\.ingest/i, () => true)).toEqual([]);
    });

    it("has no old organization id, project id or DSN key", () => {
        for (const value of [OLD_ORG_ID, ...OLD_PROJECT_IDS, ...OLD_DSN_KEYS]) {
            expect(scan(new RegExp(value), () => true), value).toEqual([]);
        }
    });

    it("no longer defines or imports the built-in DSN constant", () => {
        expect(scan(new RegExp(`\\b${OLD_CONSTANT}\\b`), () => true)).toEqual([]);
    });

    it("names no old Sentry organization slug outside the docs", () => {
        const slug = new RegExp(`\\b(?:pandian|${OLD_BRAND})-xp\\b`, "i");
        expect(scan(slug, (file) => !isDoc(file))).toEqual([]);
    });

    it("has no Sentry organization URL (https://<org>.sentry.io) outside the docs", () => {
        // docs.sentry.io (documentation) and sentry.io/api (the operator's own
        // org, from variables) are not an organization's URL.
        const hits = scan(
            /https?:\/\/(?!docs\.|www\.)[\w-]+\.sentry\.io/i,
            (file) => !isDoc(file),
        );
        expect(hits).toEqual([]);
    });

    it("pins no SENTRY_ORG or SENTRY_PROJECT value in workflows, Dockerfiles, compose or env examples", () => {
        const config = (file: string) =>
            file.startsWith(".github/") ||
            /(^|\/)Dockerfile[^/]*$/.test(file) ||
            /(^|\/)docker-compose[^/]*\.ya?ml$/.test(file) ||
            /(^|\/)\.env[^/]*example$/.test(file);
        // A literal value right after = or : (not a ${{ }} / $VAR reference).
        const pinned = /\bSENTRY_(?:ORG|PROJECT(?:_[A-Z]+)?)[ \t]*[:=][ \t]*["']?[A-Za-z0-9]/;
        expect(scan(pinned, config)).toEqual([]);
    });
});

describe("example environment files", () => {
    const examples = files.filter((f) => /(^|\/)\.env[^/]*example$/.test(f) && existsSync(path.join(repoRoot, f)));

    it("exist for the root, backend, frontend and add-in", () => {
        expect(examples.sort()).toEqual(
            [".env.example", "backend/.env.example", "frontend/.env.local.example", "word-addin/.env.example"].sort(),
        );
    });

    it.each([".env.example", "backend/.env.example", "frontend/.env.local.example", "word-addin/.env.example"])(
        "%s leaves every Sentry DSN empty and does not disable by default",
        (file) => {
            const values = parseDotenv(read(file));
            const dsnKeys = Object.keys(values).filter((k) => /SENTRY_DSN/.test(k));
            expect(dsnKeys.length, `${file} documents a DSN variable`).toBeGreaterThan(0);
            for (const key of dsnKeys) expect(values[key], `${file} ${key}`).toBe("");
            for (const key of ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"]) {
                if (key in values) expect(values[key], `${file} ${key}`).toBe("");
            }
        },
    );

    it("docker-compose passes the frontend DSN through with an empty default", () => {
        const compose = read("docker-compose.yml");
        for (const line of compose.split("\n").filter((l) => /SENTRY_DSN/.test(l) && !l.trim().startsWith("#"))) {
            expect(line).toMatch(/\$\{FRONTEND_SENTRY_DSN:-\}/);
        }
    });
});

type Step = { id?: string; name?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> };
type Job = { if?: string; steps: Step[]; strategy?: { matrix?: { include?: Record<string, string>[] } } };
const workflow = parseYaml(read(".github/workflows/publish-images.yml")) as { env?: Record<string, string>; jobs: Record<string, Job> };
const allSteps = Object.entries(workflow.jobs).flatMap(([job, j]) => j.steps.map((step) => ({ job, step })));
const UPLOAD_GUARD = /upload_maps\s*==\s*'true'/;

describe("publish-images.yml without Sentry configuration", () => {
    it("bakes no DSN literal anywhere in the workflow", () => {
        const text = read(".github/workflows/publish-images.yml");
        // Any https URL with credentials (key@host) would be a DSN.
        expect(text).not.toMatch(/https?:\/\/[\w-]+@/);
        expect(workflow.env ?? {}).not.toHaveProperty("UPSTREAM_OWNER");
    });

    it("gates every step that talks to Sentry on upload_maps", () => {
        const sentrySteps = allSteps.filter(({ step }) => {
            return /getsentry\//.test(step.uses ?? "") || /sentry\.io\/api|sentry-cli/.test(step.run ?? "") ||
                (step.env && "SENTRY_AUTH_TOKEN" in step.env);
        });
        expect(sentrySteps.map(({ step }) => step.name)).toEqual(
            expect.arrayContaining(["Check the source maps reached Sentry", "Create the Sentry release"]),
        );
        for (const { job, step } of sentrySteps) {
            expect(step.if ?? "", `${job}: ${step.name}`).toMatch(UPLOAD_GUARD);
        }
    });

    it("creates a release only from the guarded getsentry step", () => {
        const releases = allSteps.filter(({ step }) => /getsentry\/action-release/.test(step.uses ?? ""));
        expect(releases).toHaveLength(1);
        expect(releases[0].step.if).toMatch(UPLOAD_GUARD);
    });

    it("passes the upload switch, org, project and token to the image build only when upload_maps is true", () => {
        const build = workflow.jobs.build.steps.find((s) => s.id === "build")!;
        const args = String(build.with?.["build-args"] ?? "");
        const secrets = String(build.with?.secrets ?? "");
        const line = (text: string, key: string) => text.split("\n").find((l) => l.trim().startsWith(`${key}=`)) ?? "";
        expect(line(args, "SENTRY_UPLOAD_ENABLED")).toMatch(UPLOAD_GUARD);
        expect(line(args, "SENTRY_UPLOAD_ENABLED")).toMatch(/\|\|\s*'0'/);
        expect(line(args, "SENTRY_ORG")).toMatch(UPLOAD_GUARD);
        expect(line(args, "SENTRY_PROJECT")).toMatch(UPLOAD_GUARD);
        expect(line(secrets, "SENTRY_AUTH_TOKEN")).toMatch(UPLOAD_GUARD);
    });

    it("bakes a DSN only for reporting=fork and disables reporting when it is off", () => {
        const include = workflow.jobs.build.strategy?.matrix?.include ?? [];
        expect(include.length).toBeGreaterThan(0);
        for (const entry of include) {
            const args = String(entry.reporting_args ?? "");
            const lines = args.split("\n").filter(Boolean);
            const dsn = lines.filter((l) => /SENTRY_DSN=/.test(l));
            if (!lines.length) continue; // an image that bakes nothing
            expect(dsn.length, entry.image).toBe(1);
            expect(dsn[0]).toMatch(/reporting\s*==\s*'fork'\s*&&\s*vars\.FORK_SENTRY_DSN_[A-Z]+\s*\|\|\s*''/);
            const disabled = lines.find((l) => /SENTRY_DISABLED=/.test(l)) ?? "";
            expect(disabled).toMatch(/reporting\s*==\s*'off'\s*&&\s*'true'/);
        }
    });

    it("treats the identity script's outputs as the only source of reporting and upload decisions", () => {
        const identity = workflow.jobs.identity;
        const step = identity.steps.find((s) => s.id === "identity")!;
        expect(step.run).not.toMatch(/reporting=upstream/);
        expect(step.run).not.toMatch(/refusing to publish without source maps/);
    });
});

// Execute the workflow's own identity script with nothing configured: no
// variable from the test process leaks in, and absent keys (not just empty
// ones) are exercised.
function runIdentity(env: Record<string, string>) {
    const step = workflow.jobs.identity.steps.find((s) => s.id === "identity")!;
    const dir = mkdtempSync(path.join(tmpdir(), "pandian-telemetry-identity-"));
    const output = path.join(dir, "output");
    try {
        const result = spawnSync("bash", ["-c", step.run!], {
            cwd: repoRoot,
            encoding: "utf8",
            env: {
                PATH: process.env.PATH,
                ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
                REF_TYPE: "branch", REF_NAME: "main", RUN_NUMBER: "7",
                SHA: "0123456789abcdef", OWNER: "example-owner",
                // GitHub renders every unset vars.* as "" and the token check
                // as "false"; the keys are always present (the script uses set -u).
                SENTRY_ORG: "", SENTRY_PROJECT_FRONTEND: "", SENTRY_PROJECT_BACKEND: "",
                HAS_TOKEN: "false", FORK_DSN_FRONTEND: "", FORK_DSN_BACKEND: "",
                ...env,
                GITHUB_OUTPUT: output,
            },
        });
        if (result.error) throw result.error;
        const outputs = existsSync(output) ? readFileSync(output, "utf8").replace(/\r\n/g, "\n").trim().split("\n") : [];
        return { ...result, outputs };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe("publish-images identity with no Sentry variables or secrets", () => {
    it("succeeds with reporting=off and upload_maps=false when nothing is configured", () => {
        const result = runIdentity({});
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
        expect(result.outputs).toContain("upload_maps=false");
        expect(result.stderr).not.toMatch(/::error::/);
    });

    it("succeeds the same way when GitHub renders unset vars as empty and the token check as false", () => {
        const result = runIdentity({
            SENTRY_ORG: "", SENTRY_PROJECT_FRONTEND: "", SENTRY_PROJECT_BACKEND: "", HAS_TOKEN: "false",
            FORK_DSN_FRONTEND: "", FORK_DSN_BACKEND: "",
        });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
        expect(result.outputs).toContain("upload_maps=false");
    });

    it("uploads nothing when upload credentials exist but no DSN is set (maps without events are pointless)", () => {
        const result = runIdentity({
            SENTRY_ORG: "org", SENTRY_PROJECT_FRONTEND: "f", SENTRY_PROJECT_BACKEND: "b", HAS_TOKEN: "true",
        });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
        expect(result.outputs).toContain("upload_maps=false");
    });

    it.each([
        ["only the frontend DSN", { FORK_DSN_FRONTEND: "https://k@sentry.invalid/1" }],
        ["only the backend DSN", { FORK_DSN_BACKEND: "https://k@sentry.invalid/2" }],
    ])("keeps reporting off with %s", (_label, env) => {
        const result = runIdentity({ ...env, HAS_TOKEN: "true", SENTRY_ORG: "o", SENTRY_PROJECT_FRONTEND: "f", SENTRY_PROJECT_BACKEND: "b" });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
        expect(result.outputs).toContain("upload_maps=false");
    });

    it("treats whitespace-only DSN variables as unset (the runtime would trim them to nothing)", () => {
        const result = runIdentity({ FORK_DSN_FRONTEND: "  ", FORK_DSN_BACKEND: "\t", HAS_TOKEN: "true", SENTRY_ORG: "o", SENTRY_PROJECT_FRONTEND: "f", SENTRY_PROJECT_BACKEND: "b" });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
        expect(result.outputs).toContain("upload_maps=false");
    });

    it("gives any owner, including the original one, the same off result", () => {
        for (const owner of ["open-legal-products", "vjk7989", "someone-else"]) {
            const result = runIdentity({ OWNER: owner });
            expect(result.status, result.stdout + result.stderr).toBe(0);
            expect(result.outputs).toContain("reporting=off");
        }
    });
});

describe("docs/observability.md agrees that telemetry is opt-in", () => {
    const doc = read("docs/observability.md");

    it("does not say default reports go to a maintainers' organization", () => {
        expect(doc).not.toMatch(/default reports go to/i);
    });

    it("has no real DSN, only placeholders", () => {
        for (const match of doc.matchAll(/https?:\/\/([^@\s/]+)@([^\s/`)]+)/g)) {
            const host = match[2];
            expect(host, match[0]).toMatch(/^(<[\w-]+>|localhost(:\d+)?|[\w.-]+\.(invalid|example)|<[\w-]+>\.ingest\.sentry\.io)/);
        }
    });
});
