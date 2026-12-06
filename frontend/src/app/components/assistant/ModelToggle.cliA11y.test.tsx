import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CLI_MODELS } from "@pandian/client";
import { ModelToggle } from "./ModelToggle";
import type { ApiKeyState } from "@/app/lib/pandianApi";

vi.mock("@/app/hooks/useOllamaModels", () => ({ useOllamaModels: () => [] }));
vi.mock("@/app/hooks/useConfiguredModels", () => ({ useConfiguredModels: () => [] }));
vi.mock("@/app/contexts/WorkspaceContext", () => ({
    PERSONAL_WORKSPACE: "personal",
    useWorkspace: () => ({ workspaceId: "personal" }),
}));

function keys(configured: string[]): ApiKeyState {
    return Object.fromEntries(
        configured.map((provider) => [provider, { configured: true, source: "user" }]),
    ) as unknown as ApiKeyState;
}

async function openWithKeyboard() {
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("button", { name: "Choose model" })).toHaveFocus();
    await user.keyboard("{Enter}");
    return user;
}

describe("ModelToggle local coding CLIs: keyboard and accessible names", () => {
    it("opens by keyboard and names the group and every CLI option", async () => {
        render(<ModelToggle value="" onChange={vi.fn()} apiKeys={keys([])} includeCliModels />);
        await openWithKeyboard();

        const group = screen.getByRole("menuitem", { name: "Local coding CLIs" });
        expect(group).toHaveAttribute("aria-expanded", "true");
        for (const model of CLI_MODELS) {
            expect(screen.getByRole("menuitemradio", { name: model.label })).toBeInTheDocument();
        }
    });

    it("selects a CLI model by keyboard", async () => {
        const onChange = vi.fn();
        render(<ModelToggle value="" onChange={onChange} apiKeys={keys([])} includeCliModels />);
        const user = await openWithKeyboard();
        screen.getByRole("menuitemradio", { name: "Gemini CLI (local)" }).focus();
        await user.keyboard("{Enter}");
        expect(onChange).toHaveBeenCalledWith("cli/gemini");
    });

    it("collapses and re-expands the CLI group with its aria-expanded state", async () => {
        render(<ModelToggle value="cli/agy" onChange={vi.fn()} apiKeys={keys(["claude"])} includeCliModels />);
        const user = await openWithKeyboard();
        const group = screen.getByRole("menuitem", { name: "Local coding CLIs" });
        expect(group).toHaveAttribute("aria-expanded", "true");
        group.focus();
        await user.keyboard("{Enter}");
        expect(screen.getByRole("menuitem", { name: "Local coding CLIs" })).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByRole("menuitem", { name: "Antigravity CLI (local)" })).not.toBeInTheDocument();
    });

    // Pre-existing gap, not introduced by M5: packages/ui/src/dropdown.tsx
    // marks the chosen row with data-selected and a decorative aria-hidden
    // check only, so assistive technology cannot tell which model is chosen
    // (AGENTS.md: selection state needs an ARIA attribute, not visuals alone).
    // it.fails flips red once the selection is exposed: make it a plain it().
    it("exposes the selected CLI option through ARIA", async () => {
        render(<ModelToggle value="cli/codex" onChange={vi.fn()} apiKeys={keys([])} includeCliModels />);
        await openWithKeyboard();
        const selected = screen.getByRole("menuitemradio", { name: "Codex CLI (local)" });
        const state =
            selected.getAttribute("aria-checked") ??
            selected.getAttribute("aria-current") ??
            selected.getAttribute("aria-selected");
        expect(state).toBe("true");
    });

    it("marks the selected CLI option for styling and shows its label on the trigger", async () => {
        render(<ModelToggle value="cli/codex" onChange={vi.fn()} apiKeys={keys([])} includeCliModels />);
        expect(screen.getByRole("button", { name: "Choose model" })).toHaveTextContent("Codex CLI (local)");
        await openWithKeyboard();
        expect(screen.getByRole("menuitemradio", { name: "Codex CLI (local)" })).toHaveAttribute("data-selected", "true");
        expect(screen.getByRole("menuitemradio", { name: "Claude Code (local login)" })).not.toHaveAttribute("data-selected");
    });
});

describe("ModelToggle reasoning slider and CLI models", () => {
    it.each(CLI_MODELS.map((m) => m.id))("hides the reasoning control for %s", async (id) => {
        render(
            <ModelToggle
                value={id}
                onChange={vi.fn()}
                apiKeys={keys([])}
                includeCliModels
                reasoningLevel="high"
                onReasoningChange={vi.fn()}
            />,
        );
        await openWithKeyboard();
        expect(screen.queryByRole("slider", { name: "Reasoning level" })).not.toBeInTheDocument();
        expect(screen.queryByRole("menuitem", { name: /^Reasoning level/ })).not.toBeInTheDocument();
    });

    it("still shows the slider for a model with many levels", async () => {
        render(
            <ModelToggle
                value="claude-sonnet-5-5"
                onChange={vi.fn()}
                apiKeys={keys(["claude"])}
                includeCliModels
                reasoningLevel="high"
                onReasoningChange={vi.fn()}
            />,
        );
        await openWithKeyboard();
        expect(screen.getByRole("slider", { name: "Reasoning level" })).toBeInTheDocument();
    });

    it("still shows the slider at the boundary of exactly two levels (Mistral: none/high)", async () => {
        render(
            <ModelToggle
                value="mistral-large-4"
                onChange={vi.fn()}
                apiKeys={keys(["mistral"])}
                reasoningLevel="high"
                onReasoningChange={vi.fn()}
            />,
        );
        await openWithKeyboard();
        const slider = screen.getByRole("slider", { name: "Reasoning level" });
        expect(slider).toHaveAttribute("max", "1");
    });

    it("shows no slider when no reasoning handler is given, cli or not", async () => {
        render(<ModelToggle value="claude-sonnet-5-5" onChange={vi.fn()} apiKeys={keys(["claude"])} reasoningLevel="high" />);
        await openWithKeyboard();
        expect(screen.queryByRole("slider", { name: "Reasoning level" })).not.toBeInTheDocument();
    });

    it("leaves the saved reasoning level alone for a cli model", () => {
        const onReasoningChange = vi.fn();
        render(
            <ModelToggle
                value="cli/claude"
                onChange={vi.fn()}
                apiKeys={keys([])}
                includeCliModels
                reasoningLevel="high"
                onReasoningChange={onReasoningChange}
            />,
        );
        expect(onReasoningChange).not.toHaveBeenCalled();
    });
});
