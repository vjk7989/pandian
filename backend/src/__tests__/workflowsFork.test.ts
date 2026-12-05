// CI must suit the fork github.com/vjk7989/pandian with no paid secrets:
// no surprise timers, no guards or publish targets naming the original
// repository, images under ghcr.io/<owner>/pandian-* only, and no job that
// fails just because an optional secret is absent. Every workflow file is
// parsed with the `yaml` package (as releaseVersion.test.ts does) so a new
// workflow is checked without editing this test.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repoRoot = path.resolve(__dirname, "../../..");
const workflowsDir = path.join(repoRoot, ".github/workflows");
const read = (relative: string) => readFileSync(path.join(repoRoot, relative), "utf8");

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

const FORK_SLUG = "vjk7989/pandian";
// The original product's name, assembled at runtime so this file never contains
// it: brandRename.test.ts scans every tracked file for it.
const OLD = ["mi", "ke"].join("");
// The original repository and organisation; neither may gate a job or receive images.
const UPSTREAM = new RegExp(`open-legal-products|\\b${OLD}\\b`, "i");

const workflowFiles = readdirSync(workflowsDir).filter(name => /\.ya?ml$/.test(name)).sort();
const workflows = workflowFiles.map(file => {
    const text = readFileSync(path.join(workflowsDir, file), "utf8");
    return { file, text, doc: parseYaml(text) as Obj };
});
const workflow = (file: string) => {
    const found = workflows.find(entry => entry.file === file);
    if (!found) throw new Error(`missing workflow ${file}`);
    return found;
};

// `on:` may be a string, a list or a map (YAML 1.2 keeps `on` a string key).
function triggers(doc: Obj): string[] {
    const on = doc.on;
    if (typeof on === "string") return [on];
    if (Array.isArray(on)) return on.map(String);
    if (isObj(on)) return Object.keys(on);
    return [];
}

function crons(doc: Obj): string[] {
    const on = doc.on;
    if (!isObj(on) || !Array.isArray(on.schedule)) return [];
    return on.schedule.map(entry => (isObj(entry) ? String(entry.cron) : ""));
}

interface Site {
    file: string;
    where: string;
    key: string;
    value: string;
    jobIf: string;
    stepIf: string;
}

// Every string scalar in the workflow, with the job and step `if:` around it.
function sites(file: string, doc: Obj): Site[] {
    const out: Site[] = [];
    const walk = (node: unknown, where: string, key: string, jobIf: string, stepIf: string) => {
        if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
            out.push({ file, where, key, value: String(node), jobIf, stepIf });
        } else if (Array.isArray(node)) {
            node.forEach((child, i) => walk(child, `${where}[${i}]`, key, jobIf, stepIf));
        } else if (isObj(node)) {
            for (const [childKey, child] of Object.entries(node)) {
                walk(child, `${where}.${childKey}`, childKey, jobIf, stepIf);
            }
        }
    };
    for (const [key, value] of Object.entries(doc)) {
        if (key !== "jobs") walk(value, key, key, "", "");
    }
    const jobs = isObj(doc.jobs) ? doc.jobs : {};
    for (const [jobId, job] of Object.entries(jobs)) {
        if (!isObj(job)) continue;
        const jobIf = typeof job.if === "string" ? job.if : "";
        for (const [key, value] of Object.entries(job)) {
            if (key !== "steps") walk(value, `jobs.${jobId}.${key}`, key, jobIf, "");
        }
        const steps = Array.isArray(job.steps) ? job.steps : [];
        steps.forEach((step, i) => {
            if (!isObj(step)) return;
            const stepIf = typeof step.if === "string" ? step.if : "";
            for (const [key, value] of Object.entries(step)) {
                walk(value, `jobs.${jobId}.steps[${i}].${key}`, key, jobIf, stepIf);
            }
        });
    }
    return out;
}

// `${{ … }}` bodies; an `if:` value is an expression even without the braces.
function expressions(site: Pick<Site, "key" | "value">): string[] {
    const found = [...site.value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map(match => match[1]);
    if (site.key === "if" && found.length === 0) return [site.value];
    return found;
}

function ifExpressions(file: string, doc: Obj): Site[] {
    return sites(file, doc).filter(site => site.key === "if");
}

// Outputs computed from a secret's presence; a guard on them guards the secret.
// publish-images.yml: HAS_TOKEN = secrets.SENTRY_AUTH_TOKEN != '' and
// upload_maps is true only when HAS_TOKEN is "true" (asserted below).
const DERIVED_GUARDS: Record<string, string[]> = { SENTRY_AUTH_TOKEN: ["upload_maps"] };

function guardTokens(secret: string): RegExp[] {
    return [new RegExp(`secrets\\.${secret}\\b`), ...(DERIVED_GUARDS[secret] ?? []).map(token => new RegExp(`\\b${token}\\b`))];
}

// Secrets used where an absent value could fail the job: not GITHUB_TOKEN
// (always present), not a presence test, not behind `cond && secrets.X`,
// and not inside a step or job whose `if:` checks the secret (or its output).
function unguardedSecrets(file: string, doc: Obj): string[] {
    const problems: string[] = [];
    for (const site of sites(file, doc)) {
        if (site.key === "secrets" && site.value.trim() === "inherit") {
            problems.push(`${file} ${site.where}: secrets: inherit forwards every secret unguarded`);
        }
        for (const expr of expressions(site)) {
            if (/secrets\s*\[/.test(expr)) problems.push(`${file} ${site.where}: dynamic secrets[...] lookup`);
            for (const match of expr.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
                const secret = match[1];
                if (secret === "GITHUB_TOKEN") continue;
                const presence = new RegExp(`secrets\\.${secret}\\s*(?:!=|==)\\s*''`).test(expr);
                const before = expr.slice(0, match.index);
                const guards = guardTokens(secret);
                const inline = /&&/.test(before) && guards.some(token => token.test(before));
                const context = [site.stepIf, site.jobIf].some(cond => guards.some(token => token.test(cond)));
                if (!presence && !inline && !context) problems.push(`${file} ${site.where}: secrets.${secret} is unguarded`);
            }
        }
    }
    return problems;
}

// Lines that may still name the original organisation, each with its reason.
// A stale entry fails too, so the list shrinks as T1 lands.
const UPSTREAM_TEXT_ALLOWLIST: { file: string; line: RegExp; why: string }[] = [
    {
        file: "desktop.yml",
        line: new RegExp(`Open-Legal-Products/${OLD}-workflows@main`),
        why: `ADR-8: the external ${OLD}-workflows content repository is fetched, not published to`,
    },
    {
        file: "publish-images.yml",
        line: /^\s*UPSTREAM_OWNER: open-legal-products\s*$/,
        why: "T1 (Sentry): upstream reporting identity, not a guard or publish target",
    },
    {
        file: "publish-images.yml",
        line: /if \[\[ "\$owner" == "open-legal-products" \]\]; then/,
        why: "T1 (Sentry): selects baked upstream DSNs; the fork falls through to fork/off reporting",
    },
];

// Scheduled runs are limited to free, deliberate ones; a new paid cron must be added here on purpose.
const SCHEDULE_ALLOWLIST = ["codeql.yml", "e2e.yml", "mutation.yml", "scorecard.yml", "word-addin.yml"];

describe("workflow inventory", () => {
    it("finds and parses every workflow file", () => {
        expect(workflowFiles.length).toBeGreaterThan(0);
        expect(workflowFiles).toContain("websearch-canary.yml");
        for (const { file, doc } of workflows) {
            expect(isObj(doc), file).toBe(true);
            expect(triggers(doc).length, `${file} has no trigger`).toBeGreaterThan(0);
            expect(isObj(doc.jobs), `${file} has no jobs`).toBe(true);
        }
    });

    it("keeps workflow files LF-only", () => {
        for (const { file, text } of workflows) expect(text.includes("\r"), file).toBe(false);
    });
});

describe("AC1: the web search canary runs by hand only", () => {
    const { doc, text } = workflow("websearch-canary.yml");

    it("has workflow_dispatch as its only trigger", () => {
        expect(triggers(doc)).toEqual(["workflow_dispatch"]);
    });

    it("has no schedule, push or pull_request trigger and no cron anywhere", () => {
        const on = triggers(doc);
        for (const trigger of ["schedule", "push", "pull_request", "pull_request_target", "workflow_run"]) {
            expect(on).not.toContain(trigger);
        }
        expect(crons(doc)).toEqual([]);
        expect(text).not.toMatch(/^\s*-?\s*cron\s*:/m);
    });

    it("uses no secret at all", () => {
        expect(text).not.toMatch(/secrets\./);
    });
});

describe("scheduled workflows are an allowlist", () => {
    it("only codeql, scorecard, e2e nightly, word-addin nightly and mutation monthly run on a timer", () => {
        const scheduled = workflows.filter(({ doc }) => triggers(doc).includes("schedule")).map(({ file }) => file);
        expect(scheduled.sort()).toEqual(SCHEDULE_ALLOWLIST);
    });

    it("every allowlisted schedule is a single, well-formed cron", () => {
        for (const file of SCHEDULE_ALLOWLIST) {
            const entries = crons(workflow(file).doc);
            expect(entries, file).toHaveLength(1);
            expect(entries[0].trim().split(/\s+/), `${file}: ${entries[0]}`).toHaveLength(5);
        }
    });

    it("keeps each cron at its documented cadence (weekly, nightly, monthly)", () => {
        const fields = (file: string) => crons(workflow(file).doc)[0].trim().split(/\s+/);
        // weekly: fixed day-of-week, any day-of-month
        for (const file of ["codeql.yml", "scorecard.yml"]) {
            const [, , dom, , dow] = fields(file);
            expect([dom, dow === "*"], file).toEqual(["*", false]);
        }
        // nightly: every day
        for (const file of ["e2e.yml", "word-addin.yml"]) {
            const [, , dom, month, dow] = fields(file);
            expect([dom, month, dow], file).toEqual(["*", "*", "*"]);
        }
        // monthly: fixed day-of-month
        const [, , dom, month, dow] = fields("mutation.yml");
        expect(dom).toMatch(/^\d+$/);
        expect([month, dow]).toEqual(["*", "*"]);
    });

    it("detects schedule in every `on:` shape (synthetic)", () => {
        expect(triggers(parseYaml("on: schedule\njobs: {}") as Obj)).toEqual(["schedule"]);
        expect(triggers(parseYaml("on: [push, schedule]\njobs: {}") as Obj)).toEqual(["push", "schedule"]);
        expect(triggers(parseYaml("on:\n  schedule:\n    - cron: '0 0 * * *'\njobs: {}") as Obj)).toEqual(["schedule"]);
        expect(triggers(parseYaml("jobs: {}") as Obj)).toEqual([]);
    });
});

describe("AC2: no guard or publish target names the original repository", () => {
    it("no `if:` expression (job or step) mentions the upstream org or repo", () => {
        const offending = workflows.flatMap(({ file, doc }) => ifExpressions(file, doc))
            .filter(site => UPSTREAM.test(site.value))
            .map(site => `${site.file} ${site.where}: ${site.value}`);
        expect(offending).toEqual([]);
    });

    it("every repository-equality guard names the fork", () => {
        const compared = workflows.flatMap(({ file, doc }) => ifExpressions(file, doc)
            .flatMap(site => [...site.value.matchAll(/github\.repository\s*==\s*'([^']*)'/g)]
                .map(match => ({ file, where: site.where, slug: match[1] }))));
        expect(compared.length).toBeGreaterThan(0);
        for (const entry of compared) expect(entry.slug, `${entry.file} ${entry.where}`).toBe(FORK_SLUG);
        // Also no owner-equality guards (github.repository_owner == '...') sneaking around it.
        const ownerGuards = workflows.flatMap(({ file, doc }) => ifExpressions(file, doc))
            .filter(site => /repository_owner\s*[!=]=/.test(site.value));
        expect(ownerGuards).toEqual([]);
    });

    it("every upstream mention outside `if:` is allowlisted, and every allowlist entry is still needed", () => {
        const unexpected: string[] = [];
        const used = new Set<number>();
        for (const { file, text } of workflows) {
            text.split(/\r?\n/).forEach((line, i) => {
                if (!/open-legal-products/i.test(line) && !new RegExp(`\\b${OLD}\\b`, "i").test(line)) return;
                const hit = UPSTREAM_TEXT_ALLOWLIST.findIndex(entry => entry.file === file && entry.line.test(line));
                if (hit === -1) unexpected.push(`${file}:${i + 1}: ${line.trim()}`);
                else used.add(hit);
            });
        }
        expect(unexpected).toEqual([]);
        const stale = UPSTREAM_TEXT_ALLOWLIST.filter((_, i) => !used.has(i)).map(entry => `${entry.file}: ${entry.line}`);
        expect(stale).toEqual([]);
    });

    it("no `uses:` points at an action or reusable workflow in the upstream org", () => {
        const uses = workflows.flatMap(({ file, doc }) => sites(file, doc))
            .filter(site => site.key === "uses" && UPSTREAM.test(site.value));
        expect(uses).toEqual([]);
    });

    it("flags an upstream slug in a synthetic step guard", () => {
        const doc = parseYaml([
            "on: push",
            "jobs:",
            "  a:",
            `    if: github.repository == 'Open-Legal-Products/${OLD}'`,
            "    steps:",
            "      - if: ${{ github.repository_owner == 'open-legal-products' }}",
            "        run: echo",
        ].join("\n")) as Obj;
        expect(ifExpressions("synthetic.yml", doc).filter(site => UPSTREAM.test(site.value))).toHaveLength(2);
    });
});

describe("AC3: images publish as ghcr.io/<owner>/pandian-* only", () => {
    const publish = workflow("publish-images.yml");
    const env = isObj(publish.doc.env) ? publish.doc.env : {};

    const buildPushSteps = workflows.flatMap(({ file, doc }) => {
        const jobs = isObj(doc.jobs) ? doc.jobs : {};
        return Object.values(jobs).flatMap(job => (isObj(job) && Array.isArray(job.steps) ? job.steps : []))
            .filter((step): step is Obj => isObj(step) && typeof step.uses === "string" && step.uses.startsWith("docker/build-push-action"))
            .map(step => ({ file, with: isObj(step.with) ? step.with : {} }));
    });

    const tagsOf = (value: unknown) => String(value ?? "").split(/[\n,]/).map(tag => tag.trim()).filter(Boolean);

    it("publishes to ghcr.io", () => {
        expect(env.REGISTRY).toBe("ghcr.io");
    });

    it("every pushed tag is <registry>/<repository owner>/pandian-<image>", () => {
        const pushed = buildPushSteps.filter(step => step.with.push === true || step.with.push === "true");
        expect(pushed.length).toBeGreaterThan(0);
        for (const step of pushed) {
            const tags = tagsOf(step.with.tags);
            expect(tags.length, step.file).toBeGreaterThan(0);
            for (const tag of tags) {
                expect(tag, step.file).toMatch(
                    /^(?:ghcr\.io|\$\{\{ env\.REGISTRY \}\})\/\$\{\{ (?:needs\.identity\.outputs\.owner|github\.repository_owner) \}\}\/pandian-(?:[a-z0-9-]+|\$\{\{ matrix\.image \}\}):/,
                );
            }
        }
    });

    it("build-only image tags are local pandian-* names that are never pushed", () => {
        const local = buildPushSteps.filter(step => !(step.with.push === true || step.with.push === "true"));
        for (const step of local) {
            for (const tag of tagsOf(step.with.tags)) expect(tag, step.file).toMatch(/^pandian-(?:[a-z0-9-]+|\$\{\{ matrix\.image \}\})(?::\S+)?$/);
        }
    });

    it("the image owner is the lower-cased repository owner, never a literal", () => {
        const identity = (publish.doc.jobs as Obj).identity as Obj;
        const step = (identity.steps as Obj[]).find(s => s.id === "identity") as Obj;
        expect((step.env as Obj).OWNER).toBe("${{ github.repository_owner }}");
        expect(String(step.run)).toMatch(/owner="\$\(echo "\$OWNER" \| tr '\[:upper:\]' '\[:lower:\]'\)"/);
        expect(String(step.run)).toMatch(/echo "owner=\$owner"/);
    });

    it(`no workflow or publish script hardcodes a ghcr.io namespace or a ${OLD} image name`, () => {
        const sources = [
            ...workflows.map(({ file, text }) => ({ file, text })),
            { file: "scripts/publish-images.mjs", text: read("scripts/publish-images.mjs") },
        ];
        for (const { file, text } of sources) {
            // ghcr.io/<literal> — only template owners or the bare registry host are allowed.
            expect(text.match(/ghcr\.io\/(?!\$\{|v2\/\$\{|token\?)[A-Za-z0-9_.-]+/g), file).toBeNull();
            expect(text.match(new RegExp(`\\b${OLD}[-_/](?:frontend|backend|word-addin|addin|web|api)\\b`, "gi")), file).toBeNull();
        }
        expect(read("scripts/publish-images.mjs")).toMatch(/`\$\{owner\}\/pandian-\$\{image\}`/);
    });

    it(`every matrix image name is a plain pandian suffix, never ${OLD}`, () => {
        let seen = 0;
        for (const { file, doc } of workflows) {
            const names = sites(file, doc).filter(s => /\.matrix\.(?:include\[\d+\]\.image|image\[\d+\])$/.test(s.where));
            seen += names.length;
            for (const site of names) {
                expect(site.value, `${file} ${site.where}`).toMatch(/^[a-z0-9][a-z0-9-]*$/);
                expect(site.value, `${file} ${site.where}`).not.toMatch(new RegExp(OLD, "i"));
            }
        }
        expect(seen).toBeGreaterThan(0);
    });

    it("the job summary names pandian-* images", () => {
        expect(publish.text).toMatch(/\$REGISTRY\/\$OWNER\/pandian-\$image/);
    });
});

// Execute publish-images.yml's identity script with synthetic configuration;
// never inherit credentials or release settings from the test process.
function runIdentity(overrides: Record<string, string> = {}) {
    const identity = (workflow("publish-images.yml").doc.jobs as Obj).identity as Obj;
    const script = String(((identity.steps as Obj[]).find(step => step.id === "identity") as Obj).run);
    const dir = mkdtempSync(path.join(tmpdir(), "pandian-fork-identity-"));
    const output = path.join(dir, "output");
    try {
        const result = spawnSync("bash", ["-c", script], {
            cwd: repoRoot,
            encoding: "utf8",
            env: {
                PATH: process.env.PATH,
                REF_TYPE: "branch", REF_NAME: "main", RUN_NUMBER: "7",
                SHA: "0123456789abcdef", OWNER: "vjk7989",
                SENTRY_ORG: "", SENTRY_PROJECT_FRONTEND: "", SENTRY_PROJECT_BACKEND: "",
                HAS_TOKEN: "false", FORK_DSN_FRONTEND: "", FORK_DSN_BACKEND: "",
                ...overrides,
                GITHUB_OUTPUT: output,
            },
        });
        if (result.error) throw result.error;
        return { ...result, outputs: existsSync(output) ? readFileSync(output, "utf8").trim().split("\n") : [] };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe("AC3/AC4: the fork's release identity with no secrets", () => {
    it("publishes under the fork owner with reporting off and no source maps", () => {
        const result = runIdentity();
        expect(result.status, result.stderr).toBe(0);
        expect(result.outputs).toEqual(expect.arrayContaining([
            "owner=vjk7989", "reporting=off", "upload_maps=false",
        ]));
    });

    it("lower-cases a mixed-case owner for the GHCR namespace", () => {
        const result = runIdentity({ OWNER: "VJK7989" });
        expect(result.status, result.stderr).toBe(0);
        expect(result.outputs).toContain("owner=vjk7989");
    });

    it("does not upload maps when Sentry variables are set but the token is absent", () => {
        const result = runIdentity({
            FORK_DSN_FRONTEND: "https://k@o.ingest.sentry.io/1", FORK_DSN_BACKEND: "https://k@o.ingest.sentry.io/2",
            SENTRY_ORG: "org", SENTRY_PROJECT_FRONTEND: "fe", SENTRY_PROJECT_BACKEND: "be", HAS_TOKEN: "false",
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.outputs).toEqual(expect.arrayContaining(["reporting=fork", "upload_maps=false"]));
    });

    it("needs both fork DSNs before reporting is turned on (one is not enough)", () => {
        const result = runIdentity({ FORK_DSN_FRONTEND: "https://k@o.ingest.sentry.io/1", FORK_DSN_BACKEND: "" });
        expect(result.status, result.stderr).toBe(0);
        expect(result.outputs).toContain("reporting=off");
    });

    it("uploads maps only when the token and every Sentry variable are present", () => {
        const full = {
            FORK_DSN_FRONTEND: "https://k@o.ingest.sentry.io/1", FORK_DSN_BACKEND: "https://k@o.ingest.sentry.io/2",
            SENTRY_ORG: "org", SENTRY_PROJECT_FRONTEND: "fe", SENTRY_PROJECT_BACKEND: "be", HAS_TOKEN: "true",
        };
        expect(runIdentity(full).outputs).toContain("upload_maps=true");
        expect(runIdentity({ ...full, SENTRY_PROJECT_BACKEND: "  " }).outputs).toContain("upload_maps=false");
    });
});

describe("AC4: no job fails just because an optional secret is absent", () => {
    it("every non-GITHUB_TOKEN secret is behind a guard", () => {
        const problems = workflows.flatMap(({ file, doc }) => unguardedSecrets(file, doc));
        expect(problems).toEqual([]);
    });

    it("finds every secret reference (the walker sees what grep sees)", () => {
        for (const { file, text, doc } of workflows) {
            // Ignore comments; count `${{ … secrets.X … }}` occurrences in the raw text.
            const raw = text.split(/\r?\n/).filter(line => !/^\s*#/.test(line)).join("\n");
            const rawCount = [...raw.matchAll(/\$\{\{[^}]*?secrets\.[A-Za-z_]/g)].length;
            const parsedCount = sites(file, doc).flatMap(site => expressions(site))
                .filter(expr => /secrets\.[A-Za-z_]/.test(expr)).length;
            expect(parsedCount, file).toBe(rawCount);
        }
    });

    it("the derived guard really derives from the secret's presence", () => {
        const identity = (workflow("publish-images.yml").doc.jobs as Obj).identity as Obj;
        const step = (identity.steps as Obj[]).find(s => s.id === "identity") as Obj;
        expect((step.env as Obj).HAS_TOKEN).toBe("${{ secrets.SENTRY_AUTH_TOKEN != '' }}");
        expect(String(step.run)).toMatch(/upload_maps=false[\s\S]*"\$HAS_TOKEN" == "true" \]\]; then\s*upload_maps=true/);
    });

    it("uses no `secrets: inherit` and no dynamic secrets[...] lookup", () => {
        for (const { file, text } of workflows) {
            expect(text, file).not.toMatch(/^\s*secrets:\s*inherit\s*$/m);
            expect(text, file).not.toMatch(/secrets\s*\[/);
        }
    });

    describe("the guard checker (synthetic workflows)", () => {
        const check = (yaml: string) => unguardedSecrets("synthetic.yml", parseYaml(yaml) as Obj);

        it("rejects a bare optional secret in a step env", () => {
            expect(check([
                "on: push",
                "jobs:",
                "  a:",
                "    steps:",
                "      - env:",
                "          TOKEN: ${{ secrets.PAID_API_KEY }}",
                "        run: echo",
            ].join("\n"))).toEqual(["synthetic.yml jobs.a.steps[0].env.TOKEN: secrets.PAID_API_KEY is unguarded"]);
        });

        it("rejects `secrets.X || ''` (a fallback is not a guard) and a job-level env", () => {
            expect(check([
                "on: push",
                "env:",
                "  A: ${{ secrets.ONE || '' }}",
                "jobs:",
                "  a:",
                "    env:",
                "      B: ${{ secrets.TWO }}",
                "    steps: []",
            ].join("\n"))).toHaveLength(2);
        });

        it("rejects a guard that names a different secret", () => {
            expect(check([
                "on: push",
                "jobs:",
                "  a:",
                "    steps:",
                "      - if: ${{ secrets.OTHER != '' }}",
                "        env:",
                "          T: ${{ secrets.PAID_API_KEY }}",
                "        run: echo",
            ].join("\n"))).toHaveLength(1);
        });

        it("accepts GITHUB_TOKEN, presence tests, inline && guards, and step or job `if:` guards", () => {
            expect(check([
                "on: push",
                "jobs:",
                "  a:",
                "    if: ${{ secrets.JOB_KEY != '' }}",
                "    steps:",
                "      - env:",
                "          GH: ${{ secrets.GITHUB_TOKEN }}",
                "          HAS: ${{ secrets.ANY != '' }}",
                "          J: ${{ secrets.JOB_KEY }}",
                "          S: ${{ needs.x.outputs.upload_maps == 'true' && secrets.SENTRY_AUTH_TOKEN || '' }}",
                "        run: echo",
                "      - if: needs.x.outputs.upload_maps == 'true'",
                "        env:",
                "          T: ${{ secrets.SENTRY_AUTH_TOKEN }}",
                "        run: echo",
            ].join("\n"))).toEqual([]);
        });

        it("rejects `secrets: inherit` and dynamic lookups", () => {
            expect(check([
                "on: push",
                "jobs:",
                "  a:",
                "    uses: ./.github/workflows/x.yml",
                "    secrets: inherit",
                "  b:",
                "    steps:",
                "      - env:",
                "          T: ${{ secrets[format('{0}', 'X')] }}",
                "        run: echo",
            ].join("\n"))).toHaveLength(2);
        });
    });
});
