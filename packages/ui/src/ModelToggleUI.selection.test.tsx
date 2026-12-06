/**
 * BK-2: the model picker exposes the chosen model as the one checked
 * menuitemradio, its group headers stay plain menuitems, and the check mark is
 * decorative.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModelToggleUI, type ModelToggleOption } from "./ModelToggleUI";

const models: ModelToggleOption[] = [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", group: "Anthropic" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", group: "Anthropic" },
    { id: "claude-haiku-5", label: "Claude Haiku 5", group: "Anthropic" },
    { id: "gpt-x", label: "GPT X", group: "OpenAI" },
];

async function open(value: string, onChange = vi.fn()) {
    const user = userEvent.setup();
    const view = render(
        <ModelToggleUI value={value} onChange={onChange} models={models} />,
    );
    await user.tab();
    await user.keyboard("{Enter}");
    return { user, onChange, ...view };
}

const checked = () =>
    screen
        .queryAllByRole("menuitemradio")
        .filter((item) => item.getAttribute("aria-checked") === "true");

describe("ModelToggleUI selection state", () => {
    it("exposes exactly one checked model for the current value", async () => {
        await open("claude-sonnet-5-5");

        const radios = screen.getAllByRole("menuitemradio");
        expect(radios).toHaveLength(3);
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("Claude Sonnet 5.5");
        for (const name of ["Claude Opus 5.5", "Claude Haiku 5"]) {
            expect(screen.getByRole("menuitemradio", { name })).toHaveAttribute(
                "aria-checked",
                "false",
            );
        }
    });

    it("keeps group headers as menuitems with no aria-checked", async () => {
        await open("claude-sonnet-5-5");

        for (const group of ["Anthropic", "OpenAI"]) {
            const header = screen.getByRole("menuitem", { name: group });
            expect(header).not.toHaveAttribute("aria-checked");
            expect(header).not.toHaveAttribute("data-selected");
        }
    });

    it("exposes no checked model when the value is not in the list", async () => {
        await open("unknown-model");

        expect(screen.getAllByRole("menuitemradio").length).toBeGreaterThan(0);
        expect(checked()).toHaveLength(0);
    });

    it("keeps the check mark decorative: aria-hidden and out of the accessible name", async () => {
        await open("claude-opus-5-5");

        const selected = screen.getByRole("menuitemradio", { name: "Claude Opus 5.5" });
        const icons = selected.querySelectorAll("svg");
        expect(icons.length).toBeGreaterThan(0);
        for (const svg of icons) {
            expect(svg).toHaveAttribute("aria-hidden", "true");
        }

        const other = screen.getByRole("menuitemradio", { name: "Claude Haiku 5" });
        for (const svg of other.querySelectorAll("svg")) {
            expect(svg).toHaveAttribute("aria-hidden", "true");
        }
    });

    it("still selects a model by keyboard", async () => {
        const { user, onChange } = await open("claude-opus-5-5");

        screen.getByRole("menuitemradio", { name: "Claude Haiku 5" }).focus();
        await user.keyboard("{Enter}");
        expect(onChange).toHaveBeenCalledWith("claude-haiku-5");
    });
});
