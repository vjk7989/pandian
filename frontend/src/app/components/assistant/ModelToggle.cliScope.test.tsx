// Which pickers may offer the local coding CLIs (cli/*). They are text only,
// so only the plain chat composer asks for them; every other ModelToggle (the
// playbook, tabular and workflow modals and any future one) must not.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOption } from "@pandian/client";
import { CLI_MODELS } from "@pandian/client";
import type { ApiKeyState } from "@/app/lib/pandianApi";

const captured = vi.hoisted(() => ({
    props: null as null | {
        models: ModelOption[];
        reasoningLevels?: readonly string[];
        selectedLabel: string;
    },
}));

vi.mock("@pandian/ui", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@pandian/ui")>();
    return {
        ...actual,
        ModelToggleUI: (props: NonNullable<typeof captured.props>) => {
            captured.props = props;
            return null;
        },
    };
});
vi.mock("@/app/hooks/useOllamaModels", () => ({ useOllamaModels: () => [] }));
vi.mock("@/app/hooks/useConfiguredModels", () => ({ useConfiguredModels: () => [] }));
vi.mock("@/app/contexts/WorkspaceContext", () => ({
    PERSONAL_WORKSPACE: "personal",
    useWorkspace: () => ({ workspaceId: "personal" }),
}));

import { ModelToggle } from "./ModelToggle";

const CLI_IDS = CLI_MODELS.map((m) => m.id);
const SRC = path.resolve(__dirname, "../../..");

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) {
            return name === "node_modules" ? [] : sources(file);
        }
        return /\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [file] : [];
    });
}

/** Every `<ModelToggle …>` opening tag in production source, by file. */
function modelToggleUsages(): Array<{ file: string; tag: string }> {
    return sources(SRC).flatMap((file) => {
        const text = readFileSync(file, "utf8");
        const tags = [...text.matchAll(/<ModelToggle\b[\s\S]*?\/>/g)].map((m) => m[0]);
        return tags.map((tag) => ({
            file: path.relative(SRC, file).split(path.sep).join("/"),
            tag,
        }));
    });
}

function allKeys(): ApiKeyState {
    return Object.fromEntries(
        ["claude", "gemini", "openai", "mistral", "openrouter", "vercel", "bedrock", "azure", "xai"].map(
            (provider) => [provider, { configured: true, source: "user" }],
        ),
    ) as unknown as ApiKeyState;
}

const noKeys = {} as ApiKeyState;

beforeEach(() => {
    captured.props = null;
});

describe("ModelToggle usages (source scan)", () => {
    it("finds the known pickers, so the scan itself is not vacuous", () => {
        const files = new Set(modelToggleUsages().map((u) => u.file));
        for (const expected of [
            "app/components/assistant/ChatInput.tsx",
            "app/components/playbooks/PlaybookNewRun.tsx",
            "app/components/tabular/NewTRModal.tsx",
            "app/components/tabular/TabularReviewView.tsx",
            "app/components/workflows/UseWorkflowModal.tsx",
        ]) {
            expect(files).toContain(expected);
        }
    });

    it("lets only the chat composer pass includeCliModels", () => {
        const including = modelToggleUsages()
            .filter((u) => /\bincludeCliModels\b/.test(u.tag))
            .map((u) => u.file);
        expect(including).toEqual(["app/components/assistant/ChatInput.tsx"]);
    });

    it("lets only the main assistant chat ask the composer for them", () => {
        const including = sources(SRC)
            .flatMap((file) => {
                const text = readFileSync(file, "utf8");
                const tags = [...text.matchAll(/<ChatInput\b[\s\S]*?>/g)].map((m) => m[0]);
                return tags
                    .filter((tag) => /\bincludeCliModels\b/.test(tag))
                    .map(() => path.relative(SRC, file).split(path.sep).join("/"));
            })
            .sort();
        // Not the tabular-review chat (TRChatPanel) or project chat (ProjectChatPanel).
        expect(including).toEqual([
            "app/components/assistant/ChatView.tsx",
            "app/components/assistant/InitialView.tsx",
        ]);
    });

    it("uses no JSX prop spread that could smuggle includeCliModels in", () => {
        for (const usage of modelToggleUsages()) {
            if (usage.file === "app/components/assistant/ChatInput.tsx") continue;
            expect(usage.tag, usage.file).not.toMatch(/\s\{\s*\.\.\.[\w.]+\s*\}/);
        }
    });

    it("keeps CLI_MODELS out of every other frontend source", () => {
        const offenders = sources(SRC)
            .filter((file) => /\bCLI_MODELS\b/.test(readFileSync(file, "utf8")))
            .map((file) => path.relative(SRC, file).split(path.sep).join("/"));
        expect(offenders).toEqual(["app/components/assistant/ModelToggle.tsx"]);
    });

    it("keeps every cli/* reference out of the Word add-in sources", () => {
        const addin = path.resolve(SRC, "../../word-addin/src");
        const offenders = sources(addin).filter((file) =>
            /\bCLI_MODELS\b|\bisCliModelId\b|includeCliModels|["'`]cli\//.test(readFileSync(file, "utf8")),
        );
        expect(offenders).toEqual([]);
    });
});

describe("ModelToggle options", () => {
    it.each([
        ["no keys", noKeys],
        ["every key", allKeys()],
        ["unknown keys (fail open)", undefined],
    ] as const)("offers no cli model by default (%s)", (_name, apiKeys) => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={apiKeys} />);
        const ids = captured.props!.models.map((m) => m.id);
        expect(ids.filter((id) => id.startsWith("cli/"))).toEqual([]);
    });

    it("offers no cli model when includeCliModels is explicitly false", () => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={allKeys()} includeCliModels={false} />);
        expect(captured.props!.models.some((m) => m.id.startsWith("cli/"))).toBe(false);
    });

    it.each([
        ["no keys", noKeys],
        ["every key", allKeys()],
        ["unknown keys (fail open)", undefined],
    ] as const)("offers exactly the four CLIs for the chat composer (%s)", (_name, apiKeys) => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={apiKeys} includeCliModels />);
        const cli = captured.props!.models.filter((m) => m.id.startsWith("cli/"));
        expect(cli.map((m) => m.id)).toEqual(CLI_IDS);
        expect(new Set(cli.map((m) => m.group))).toEqual(new Set(["Local coding CLIs"]));
    });

    it("with no keys, the chat composer is not an empty picker", () => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={noKeys} includeCliModels />);
        expect(captured.props!.models.map((m) => m.id)).toEqual(CLI_IDS);
        expect(captured.props!.selectedLabel).toBe("Select model");
    });

    it("leaves the non-cli options identical with and without the flag", () => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={allKeys()} />);
        const without = captured.props!.models.map((m) => m.id);
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={allKeys()} includeCliModels />);
        const withCli = captured.props!.models.map((m) => m.id).filter((id) => !id.startsWith("cli/"));
        expect(withCli).toEqual(without);
    });

    it("a saved cli value in a picker that excludes cli models is not shown as selected", () => {
        render(<ModelToggle value="cli/claude" onChange={vi.fn()} apiKeys={allKeys()} />);
        expect(captured.props!.selectedLabel).toBe("Select model");
    });

    it("gives a cli model no reasoning choice", () => {
        render(<ModelToggle value="cli/codex" onChange={vi.fn()} apiKeys={noKeys} includeCliModels />);
        expect(captured.props!.reasoningLevels).toEqual(["none"]);
    });
});
