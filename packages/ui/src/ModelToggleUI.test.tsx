import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ModelToggleUI, type ModelToggleOption } from "./ModelToggleUI";

const models: ModelToggleOption[] = [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", group: "Anthropic" },
];

describe("ModelToggleUI as a form field", () => {
    it("can be a grey flat field, like a flat select", () => {
        render(
            <ModelToggleUI
                value="claude-opus-5-5"
                onChange={vi.fn()}
                models={models}
                selectedLabel="Claude Opus 5.5"
                selectedAvailable
                modalInput="flat"
            />,
        );
        const trigger = screen.getByRole("button", { name: "Choose model" });
        expect(trigger).toHaveTextContent("Claude Opus 5.5");
        expect(trigger).toHaveClass("w-full", "bg-app-surface-active", "rounded-xl");
    });

    it("keeps the glass field by default", () => {
        render(
            <ModelToggleUI
                value="claude-opus-5-5"
                onChange={vi.fn()}
                models={models}
                selectedLabel="Claude Opus 5.5"
                selectedAvailable
                modalInput
            />,
        );
        expect(screen.getByRole("button", { name: "Choose model" })).not.toHaveClass(
            "bg-app-surface-active",
        );
    });

    it("shows the empty state flat too", () => {
        render(<ModelToggleUI value="" onChange={vi.fn()} models={[]} modalInput="flat" onEmptyClick={vi.fn()} />);
        expect(screen.getByRole("button", { name: "No models available" })).toHaveClass(
            "bg-app-surface-active",
        );
    });
});

describe("local coding CLI models", () => {
    it("have no reasoning levels to choose from", async () => {
        const { reasoningLevelsForModel } = await import("./ModelToggleUI");
        expect(reasoningLevelsForModel("cli/claude")).toEqual(["none"]);
        expect(reasoningLevelsForModel("cli/claude-opus-5-5")).toEqual(["none"]);
    });

    it("are grouped under Local coding CLIs, after Local", async () => {
        const { orderedModelGroups } = await import("./ModelToggleUI");
        expect(
            orderedModelGroups([
                { id: "cli/codex", label: "Codex CLI (local)", group: "Local coding CLIs" },
                { id: "ollama/x", label: "X", group: "Local" },
                { id: "claude-opus-5-5", label: "Opus", group: "Anthropic" },
            ]),
        ).toEqual(["Anthropic", "Local", "Local coding CLIs"]);
    });
});
