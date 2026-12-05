import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Keeps the operator-facing docs and the code that implements them in step:
// every variable in an .env.example is read somewhere outside the docs, every
// `npm run <script>` in the docs exists, relative doc links resolve, the
// documented rate-limit defaults are the code's, and the credits keep the
// upstream MIT notice verbatim.
//
// The upstream product name is assembled at runtime so this file never
// contains it (see brandRename.test.ts).
const UPSTREAM = ["M", "i", "k", "e"].join("");

const repoRoot = path.resolve(__dirname, "../../..");
const abs = (relative: string) => path.join(repoRoot, relative);
const read = (relative: string) =>
    readFileSync(abs(relative), "utf8").replace(/\r\n/g, "\n");
const lineOf = (text: string, index: number) =>
    text.slice(0, index).split("\n").length;

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "build", "coverage", "__tests__"]);
const CODE_FILE = /\.(?:[cm]?[jt]sx?|ya?ml|sh|toml|json)$|(?:^|\/)Dockerfile$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function walk(relative: string, out: string[]): void {
    const full = abs(relative);
    if (!existsSync(full)) return;
    if (statSync(full).isFile()) {
        out.push(relative);
        return;
    }
    for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) walk(child, out);
        else if (CODE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) out.push(child);
    }
}

const ENV_EXAMPLES = [".env.example", "backend/.env.example", "word-addin/.env.example"];

// Production code, build and deploy config: where a variable can be consumed.
const CONSUMER_ROOTS = [
    "backend/src",
    "backend/scripts",
    "backend/supabase",
    "backend/Dockerfile",
    "frontend/src",
    "frontend/next.config.ts",
    "frontend/Dockerfile",
    "word-addin/src",
    "word-addin/scripts",
    "word-addin/webpack.config.js",
    "word-addin/server.mjs",
    "word-addin/Dockerfile",
    "packages",
    "desktop/src",
    "desktop/scripts",
    "scripts",
    "docker-compose.yml",
];

describe("docs and code stay in sync", () => {
    it("every variable in an .env.example is read by code, a script or Compose", () => {
        const files: string[] = [];
        for (const root of CONSUMER_ROOTS) walk(root, files);
        const haystack = files.map((f) => readFileSync(abs(f), "utf8")).join("\n");
        // MCP OAuth providers read `${envPrefix}_<SUFFIX>` (lib/mcp/oauth.ts).
        const prefixes = [...haystack.matchAll(/envPrefix:\s*"([A-Z0-9_]+)"/g)].map((m) => m[1]);
        const composed = (name: string) =>
            prefixes.some(
                (prefix) =>
                    name.startsWith(`${prefix}_`) &&
                    haystack.includes(`\${prefix}_${name.slice(prefix.length + 1)}\``),
            );

        const unread: string[] = [];
        for (const example of ENV_EXAMPLES) {
            const names = new Set(
                [...read(example).matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]),
            );
            expect(names.size, `${example} lists no variables`).toBeGreaterThan(0);
            for (const name of names) {
                const direct = new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(haystack);
                if (!direct && !composed(name)) {
                    unread.push(`${example}: ${name}`);
                }
            }
        }
        expect(unread).toEqual([]);
    });

    it("the documented MCP endpoint rate-limit defaults are the code's", () => {
        const app = read("backend/src/app.ts");
        const example = read("backend/.env.example");
        const doc = read("docs/mcp-server.md");
        for (const name of ["RATE_LIMIT_MCP_WINDOW_MINUTES", "RATE_LIMIT_MCP_MAX"]) {
            const code = new RegExp(`envInt\\("${name}",\\s*(\\d+)\\)`).exec(app);
            expect(code, `${name} is not read with envInt in app.ts`).not.toBeNull();
            const documented = new RegExp(`^#?${name}=(\\d+)$`, "m");
            expect(documented.exec(example)?.[1], `backend/.env.example ${name}`).toBe(code![1]);
            expect(documented.exec(doc)?.[1], `docs/mcp-server.md ${name}`).toBe(code![1]);
        }
    });

    it("every `npm run <script>` in the README and docs exists in its package", () => {
        const scripts = new Map<string, Set<string>>();
        for (const dir of [".", "backend", "frontend", "word-addin", "desktop"]) {
            const file = abs(`${dir}/package.json`);
            if (!existsSync(file)) continue;
            const pkg = JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, string> };
            scripts.set(dir, new Set(Object.keys(pkg.scripts ?? {})));
        }
        const docs = [
            "README.md",
            "CONTRIBUTING.md",
            "backend/.env.example",
            ...readdirSync(abs("docs"))
                .filter((f) => f.endsWith(".md"))
                .map((f) => `docs/${f}`),
        ];
        const problems: string[] = [];
        for (const doc of docs) {
            const text = read(doc);
            const re = /npm run ([A-Za-z0-9:_.-]+)((?:[ \t]+--?[A-Za-z-]+(?:[= ][^\s`]+)?)*)/g;
            for (const m of text.matchAll(re)) {
                const name = m[1];
                const where = `${doc}:${lineOf(text, m.index!)}`;
                const prefix = /--prefix[= ]([^\s`]+)/.exec(m[2] ?? "")?.[1]?.replace(/\/$/, "");
                if (prefix) {
                    const own = scripts.get(prefix);
                    if (!own) problems.push(`${where} unknown --prefix ${prefix}`);
                    else if (!own.has(name)) problems.push(`${where} ${prefix}/package.json has no "${name}"`);
                } else if (![...scripts.values()].some((s) => s.has(name))) {
                    problems.push(`${where} no package.json has "${name}"`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    it("relative links in the README and docs point at files and headings that exist", () => {
        const slug = (heading: string) =>
            heading
                .trim()
                .toLowerCase()
                .replace(/[`*_]/g, "")
                .replace(/[^\p{L}\p{N}\s-]/gu, "")
                .replace(/\s/g, "-");
        const anchorsCache = new Map<string, Set<string>>();
        const anchors = (file: string) => {
            let found = anchorsCache.get(file);
            if (found) return found;
            found = new Set<string>();
            let fenced = false;
            for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
                if (/^\s*```/.test(line)) fenced = !fenced;
                const m = fenced ? null : /^#{1,6}\s+(.*)$/.exec(line);
                if (!m) continue;
                const base = slug(m[1]);
                let id = base;
                for (let i = 1; found.has(id); i++) id = `${base}-${i}`;
                found.add(id);
            }
            anchorsCache.set(file, found);
            return found;
        };
        const docs = [
            "README.md",
            "CREDITS.md",
            "SECURITY.md",
            ...readdirSync(abs("docs"))
                .filter((f) => f.endsWith(".md"))
                .map((f) => `docs/${f}`),
        ];
        const broken: string[] = [];
        for (const doc of docs) {
            const text = read(doc);
            for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
                const target = m[1];
                if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // http:, mailto:
                const [file, anchor] = target.split("#");
                const resolved = file ? path.resolve(path.dirname(abs(doc)), file) : abs(doc);
                const where = `${doc}:${lineOf(text, m.index!)} -> ${target}`;
                if (!existsSync(resolved)) broken.push(`${where} (missing file)`);
                else if (anchor && resolved.endsWith(".md") && !anchors(resolved).has(anchor)) {
                    broken.push(`${where} (missing heading)`);
                }
            }
        }
        expect(broken).toEqual([]);
    });

    it("CREDITS.md keeps the upstream MIT notice verbatim and names the upstream project", () => {
        const credits = read("CREDITS.md");
        const quoted = credits
            .split("\n")
            .filter((line) => line.startsWith(">"))
            .map((line) => line.replace(/^> ?/, ""))
            .join("\n")
            .trim();
        expect(quoted).toBe(read("LICENSE").trim());
        expect(read("LICENSE")).toContain("Copyright (c) 2026 Open Legal Products, Inc.");
        expect(credits).toContain(`## Based on ${UPSTREAM}`);
        expect(credits).toMatch(
            new RegExp(`based on \\*\\*${UPSTREAM}\\*\\* by Open Legal Products, Inc\\., released under the\\s+MIT License`),
        );
    });
});
