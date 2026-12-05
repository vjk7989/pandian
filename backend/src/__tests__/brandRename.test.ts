import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// The product was renamed to Pandian. These checks keep the old brand from
// creeping back into tracked source, paths, package scope, environment
// variables, CI gates, image names and desktop/add-in identity.
//
// The old name is assembled at runtime so this file never contains it
// itself: once tracked, it is scanned like every other file.
const OLD = ["m", "i", "k", "e"].join("");
const OLD_UPPER = OLD.toUpperCase();
const OLD_RE = new RegExp(OLD, "i");

const repoRoot = path.resolve(__dirname, "../../..");
const abs = (relative: string) => path.join(repoRoot, relative);
const read = (relative: string) =>
    readFileSync(abs(relative), "utf8").replace(/\r\n/g, "\n");

// Index paths, always forward-slashed. Files staged for deletion but still
// listed are skipped when absent from the working tree.
const trackedFiles: string[] = execFileSync(
    "git",
    ["-c", "core.quotepath=off", "ls-files", "-z"],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
    .split("\0")
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, "/"));

// Content allowlist: shipped migrations are immutable, and the licence and
// credits name the upstream project.
const isContentExempt = (file: string) =>
    file.startsWith("backend/migrations/") ||
    file === "LICENSE" ||
    file === "CREDITS.md";

// Protected external references that legitimately keep the old name.
const PROTECTED = [
    new RegExp(`open-legal-products/${OLD}-workflows`, "gi"),
    new RegExp(`open-legal-products/${OLD}/(?:pull|blob|issues)/`, "gi"),
];
// The legacy OAuth client token is allowed only in docs/test-evidence.
const LEGACY_OAUTH_TOKEN = new RegExp(`${OLD}amal`, "gi");
// SKILL.md frontmatter keys of the external Open-Legal-Products workflows
// repository, read verbatim. Only these exact lowercase tokens, bounded on
// both sides so a longer key such as "<old>-type-x" is still flagged.
const EXTERNAL_FRONTMATTER_KEYS = new RegExp(
    `(?<![A-Za-z0-9_-])${OLD}-(?:display-name|type|availability)(?![A-Za-z0-9_-])`,
    "g",
);
// Subresource-integrity hashes in lockfiles are random base64.
const INTEGRITY_HASH = /sha(?:1|256|384|512)-[A-Za-z0-9+/=]+/g;

const isBinary = (buf: Buffer) =>
    buf.subarray(0, Math.min(buf.length, 8000)).includes(0);

function scrubAllowed(file: string, text: string): string {
    let out = text.replace(INTEGRITY_HASH, "");
    for (const re of PROTECTED) out = out.replace(re, "");
    out = out.replace(EXTERNAL_FRONTMATTER_KEYS, "");
    if (file.startsWith("docs/test-evidence/"))
        out = out.replace(LEGACY_OAUTH_TOKEN, "");
    return out;
}

// Text of every tracked, non-binary, non-exempt file, read once.
let textCache: Map<string, string> | undefined;
function trackedTexts(): Map<string, string> {
    if (textCache) return textCache;
    textCache = new Map();
    for (const file of trackedFiles) {
        if (isContentExempt(file)) continue;
        const full = abs(file);
        if (!existsSync(full)) continue;
        const buf = readFileSync(full);
        if (!isBinary(buf)) textCache.set(file, buf.toString("utf8"));
    }
    return textCache;
}
const filesMatching = (re: RegExp) =>
    [...trackedTexts()].filter(([, text]) => re.test(text)).map(([f]) => f);

function offendingLines(file: string, text: string): string[] {
    const hits: string[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        if (OLD_RE.test(scrubAllowed(file, lines[i])))
            hits.push(`${file}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
    }
    return hits;
}

const workflowFiles = trackedFiles.filter((f) =>
    /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f),
);

describe("brand rename: allowlist scrubber", () => {
    // Guards the guard: the allowlist must be narrow, or the scan below
    // proves nothing.
    it("removes only the protected external references", () => {
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "README.md",
                    `https://github.com/Open-Legal-Products/${OLD}-workflows`,
                ),
            ),
        ).toBe(false);
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "README.md",
                    `https://github.com/open-legal-products/${OLD}/pull/12`,
                ),
            ),
        ).toBe(false);
        // The bare upstream repository (not a pull/blob/issues link) is not
        // protected.
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "README.md",
                    `https://github.com/open-legal-products/${OLD}`,
                ),
            ),
        ).toBe(true);
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "README.md",
                    `https://github.com/open-legal-products/${OLD}/tree/main`,
                ),
            ),
        ).toBe(true);
    });

    it("allows the legacy OAuth token only under docs/test-evidence", () => {
        const line = `client_id=${OLD}amal`;
        expect(OLD_RE.test(scrubAllowed("docs/test-evidence/x.md", line))).toBe(
            false,
        );
        expect(OLD_RE.test(scrubAllowed("docs/other.md", line))).toBe(true);
        expect(
            OLD_RE.test(scrubAllowed("backend/src/x.ts", line.toUpperCase())),
        ).toBe(true);
    });

    it("strips lockfile integrity hashes but not ordinary words", () => {
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "frontend/package-lock.json",
                    `"integrity": "sha512-ra/mB6${OLD.toUpperCase().slice(0, 1)}ikESDUO7Yg+Mi95b=="`,
                ),
            ),
        ).toBe(false);
        expect(
            OLD_RE.test(
                scrubAllowed(
                    "frontend/package-lock.json",
                    `"name": "@${OLD}/ui"`,
                ),
            ),
        ).toBe(true);
    });

    it("allows only the exact external frontmatter keys", () => {
        for (const key of ["display-name", "type", "availability"]) {
            for (const line of [
                `  ${OLD}-${key}: "x"`,
                `const K = "${OLD}-${key}";`,
                `- The \`metadata.${OLD}-${key}\` key`,
            ])
                expect(OLD_RE.test(scrubAllowed("any/file.ts", line)), line).toBe(
                    false,
                );
        }
        for (const line of [
            `${OLD}-foo: x`,
            `${OLD}_type: x`,
            `${OLD}-types: x`,
            `${OLD}-type-x: x`,
            `x-${OLD}-type: x`,
            `x${OLD}-type: x`,
            `${OLD}-display: x`,
            `${OLD_UPPER}-TYPE: x`,
            `import "@${OLD}/x"`,
            `${OLD}-type: x and @${OLD}/ui`,
            `${OLD}`,
        ])
            expect(OLD_RE.test(scrubAllowed("any/file.ts", line)), line).toBe(
                true,
            );
    });

    it("matches every case of the old name", () => {
        for (const v of [OLD, OLD_UPPER, "Mi" + "ke", "mI" + "Ke"])
            expect(OLD_RE.test(v)).toBe(true);
    });
});

describe("brand rename: tracked files", () => {
    it("lists tracked files", () => {
        expect(trackedFiles.length).toBeGreaterThan(100);
    });

    it("no tracked path contains the old name", () => {
        const bad = trackedFiles.filter((f) => OLD_RE.test(f));
        expect(bad, "rename these paths (git mv)").toEqual([]);
    });

    it("no tracked text file contains the old name outside the allowlist", () => {
        const hits: string[] = [];
        for (const [file, text] of trackedTexts()) {
            // Fast path: skip files with no case-insensitive match at all.
            if (!OLD_RE.test(text)) continue;
            hits.push(...offendingLines(file, text));
        }
        expect(hits, "replace the old brand in these lines").toEqual([]);
    }, 120000);
});

describe("brand rename: package scope @pandian/*", () => {
    const PACKAGES = ["client", "contracts", "ui"] as const;

    it.each(PACKAGES)("packages/%s/package.json is named @pandian/%s", (pkg) => {
        const json = JSON.parse(read(`packages/${pkg}/package.json`));
        expect(json.name).toBe(`@pandian/${pkg}`);
    });

    const tsconfigPaths = (file: string): Record<string, string[]> => {
        // tsconfig allows whole-line comments and trailing commas. Block
        // comments are not stripped: "@/*" globs would look like one.
        const raw = read(file)
            .replace(/^\s*\/\/.*$/gm, "")
            .replace(/,(\s*[}\]])/g, "$1");
        return JSON.parse(raw).compilerOptions.paths ?? {};
    };

    it.each(["frontend/tsconfig.json", "word-addin/tsconfig.json"])(
        "%s maps @pandian/{contracts,ui,client} to existing package files",
        (file) => {
            const paths = tsconfigPaths(file);
            for (const pkg of PACKAGES) {
                const target = paths[`@pandian/${pkg}`];
                expect(target, `${file} lacks @pandian/${pkg}`).toBeDefined();
                const resolved = path.resolve(
                    path.dirname(abs(file)),
                    target[0],
                );
                expect(existsSync(resolved), resolved).toBe(true);
                expect(
                    path.relative(abs("packages"), resolved).split(path.sep)[0],
                ).toBe(pkg);
            }
            for (const key of Object.keys(paths))
                expect(key.startsWith(`@${OLD}/`), key).toBe(false);
        },
    );

    it("word-addin webpack aliases @pandian/ui and @pandian/client to packages/*", () => {
        const src = read("word-addin/webpack.config.js");
        expect(src).toMatch(
            /"@pandian\/ui":\s*sharedPackage\("ui"\)/,
        );
        expect(src).toMatch(
            /"@pandian\/client":\s*sharedPackage\("client"\)/,
        );
        expect(src).toMatch(
            /path\.resolve\(__dirname,\s*"\.\.",\s*"packages",\s*name,\s*"src",\s*"index\.ts"\)/,
        );
        for (const pkg of ["ui", "client"])
            expect(existsSync(abs(`packages/${pkg}/src/index.ts`))).toBe(true);
    });

    it("frontend vitest aliases @pandian/ui and @pandian/client to existing files", () => {
        const src = read("frontend/vitest.config.mts");
        for (const pkg of ["ui", "client"]) {
            const m = new RegExp(
                `find:\\s*/\\^@pandian\\\\/${pkg}\\$/,\\s*replacement:\\s*resolvePath\\("([^"]+)"\\)`,
            ).exec(src);
            expect(m, `vitest alias for @pandian/${pkg}`).not.toBeNull();
            expect(
                existsSync(path.resolve(abs("frontend"), m![1])),
                m![1],
            ).toBe(true);
        }
    });

    it.each([
        ["frontend/Dockerfile", ["contracts", "ui", "client"]],
        ["word-addin/Dockerfile", ["contracts", "ui", "client"]],
        ["backend/Dockerfile", ["contracts"]],
    ] as const)("%s copies the shared packages it consumes", (file, pkgs) => {
        const src = read(file);
        for (const pkg of pkgs) {
            expect(src).toMatch(
                new RegExp(`^COPY packages/${pkg}(?:\\s|/)`, "m"),
            );
            expect(existsSync(abs(`packages/${pkg}`))).toBe(true);
        }
    });

    it("frontend architecture test expects the @pandian scope", () => {
        const src = read("frontend/src/__tests__/architecture.test.ts");
        expect(src).toContain('"@pandian/contracts"');
        expect(src).toContain('"@pandian/client"');
        expect(src).toContain('"@pandian/ui"');
    });
});

describe("brand rename: environment variables", () => {
    const OLD_ENV = new RegExp(`\\b${OLD_UPPER}_[A-Z0-9_]*`, "g");
    const OLD_ENV_READ = new RegExp(
        `process\\.env(?:\\.|\\[\\s*["'\`])(?:REACT_APP_)?${OLD_UPPER}_`,
    );

    const sourceFiles = trackedFiles.filter(
        (f) =>
            /^(backend\/src|desktop\/src)\//.test(f) &&
            /\.(?:[cm]?[jt]sx?)$/.test(f),
    );

    it("backend/src and desktop/src never read an old-prefixed variable", () => {
        expect(sourceFiles.length).toBeGreaterThan(0);
        const bad = sourceFiles.filter((f) => {
            const full = abs(f);
            return existsSync(full) && OLD_ENV_READ.test(readFileSync(full, "utf8"));
        });
        expect(bad).toEqual([]);
    });

    it("backend/src reads PANDIAN_* variables", () => {
        const reads = sourceFiles.filter(
            (f) =>
                f.startsWith("backend/src/") &&
                existsSync(abs(f)) &&
                /process\.env\.PANDIAN_/.test(readFileSync(abs(f), "utf8")),
        );
        expect(reads.length).toBeGreaterThan(0);
    });

    const configFiles = [
        "docker-compose.yml",
        ".env.example",
        "backend/.env.example",
        "frontend/.env.local.example",
        "word-addin/.env.example",
        "word-addin/webpack.config.js",
    ];

    it.each(configFiles)("%s names no old-prefixed variable", (file) => {
        expect(read(file).match(OLD_ENV) ?? []).toEqual([]);
    });

    it.each([
        "docker-compose.yml",
        ".env.example",
        "backend/.env.example",
        "word-addin/webpack.config.js",
    ])("%s uses PANDIAN_* variables", (file) => {
        expect(read(file)).toMatch(/\bPANDIAN_[A-Z0-9_]+/);
    });
});

describe("brand rename: images and CI gate", () => {
    it("finds workflow files", () => {
        expect(workflowFiles.length).toBeGreaterThan(0);
    });

    it.each(workflowFiles)(
        "%s gates every github.repository comparison on vjk7989/pandian",
        (file) => {
            const src = read(file);
            const comparisons = [
                ...src.matchAll(
                    /github\.repository\s*(?:==|!=)\s*'([^']*)'/g,
                ),
            ].map((m) => m[1]);
            for (const slug of comparisons) expect(slug).toBe("vjk7989/pandian");
            // No comparison written with double quotes or reversed operands
            // escapes the check above.
            expect(src).not.toMatch(/github\.repository\s*(?:==|!=)\s*"/);
            expect(src).not.toMatch(/'[^']*'\s*(?:==|!=)\s*github\.repository\b/);
        },
    );

    it("at least one workflow gates on the new slug", () => {
        const gated = workflowFiles.filter((f) =>
            read(f).includes("github.repository == 'vjk7989/pandian'"),
        );
        expect(gated.length).toBeGreaterThan(0);
    });

    it("docker-compose pulls ghcr.io/vjk7989/pandian-* images", () => {
        const src = read("docker-compose.yml");
        const images = [...src.matchAll(/^\s*image:\s*(?:&\S+\s+)?(\S+)/gm)]
            .map((m) => m[1])
            .filter((img) => img.includes("ghcr.io"));
        expect(images.length).toBeGreaterThan(0);
        for (const img of images)
            expect(img).toMatch(/ghcr\.io\/vjk7989\}?\/pandian-[a-z-]+/);
    });

    it("no tracked file references an old-named ghcr image", () => {
        const re = new RegExp(`ghcr\\.io/[^\\s"'/]+/${OLD}`, "i");
        const bad = filesMatching(re);
        expect(bad).toEqual([]);
    });
});

describe("brand rename: product identity", () => {
    const builderConfigs = trackedFiles.filter((f) =>
        /^desktop\/electron-builder[^/]*\.json$/.test(f),
    );

    it("finds the electron-builder configs", () => {
        expect(builderConfigs).toEqual(
            expect.arrayContaining([
                "desktop/electron-builder.json",
                "desktop/electron-builder.local.json",
                "desktop/electron-builder.release.json",
            ]),
        );
    });

    it.each(builderConfigs)("%s identifies as com.vjk7989.pandian / Pandian", (file) => {
        const json = JSON.parse(read(file));
        expect(json.appId).toBe("com.vjk7989.pandian");
        expect(json.productName).toBe("Pandian");
    });

    it("Word add-in manifest names Pandian as provider and display name", () => {
        const xml = read("word-addin/manifest.xml");
        expect(xml).toMatch(/<ProviderName>\s*Pandian\s*<\/ProviderName>/);
        expect(xml).toMatch(/<DisplayName\s+DefaultValue="Pandian"\s*\/>/);
    });

    it("the old domain is gone, and no hosted-service domain is advertised", () => {
        const oldDomain = new RegExp(`${OLD}oss\\.com`, "i");
        const bad = filesMatching(oldDomain);
        expect(bad).toEqual([]);
        // Pandian has no website or hosted service: the placeholder domain
        // is for tests and examples only, never a product link.
        expect(read("README.md")).not.toContain("pandian.example");
        expect(read("SECURITY.md")).not.toContain("pandian.example");
    });
});
