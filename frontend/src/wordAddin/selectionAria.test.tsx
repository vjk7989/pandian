/**
 * BK-2 in the Word add-in: the menus that pass `selected` to the shared
 * DropdownItem (the composer's edit-apply mode menu and the modal form
 * select) expose exactly one checked menuitemradio for the current value.
 *
 * The add-in sources are loaded through a dynamic import whose specifier is
 * cast to string, so the frontend typecheck does not follow them.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";

type EditApplyModeMenuProps = {
    mode: "approval" | "direct";
    onModeChange: (mode: "approval" | "direct") => void;
};
type AddinModalSelectProps = {
    id: string;
    value: string;
    options: readonly (string | { value: string; label: string })[];
    onChange: (value: string) => void;
    disabled?: boolean;
    "aria-label"?: string;
};

async function loadEditApplyModeMenu() {
    const mod = (await import(
        "../../../word-addin/src/taskpane/components/assistant/EditApplyModeMenu" as string
    )) as { EditApplyModeMenu: ComponentType<EditApplyModeMenuProps> };
    return mod.EditApplyModeMenu;
}

async function loadModalSelect() {
    const mod = (await import(
        "../../../word-addin/src/taskpane/components/primitives/ModalForm" as string
    )) as { ModalSelect: ComponentType<AddinModalSelectProps> };
    return mod.ModalSelect;
}

const checked = () =>
    screen
        .queryAllByRole("menuitemradio")
        .filter((item) => item.getAttribute("aria-checked") === "true");

describe("add-in EditApplyModeMenu selection state", () => {
    it.each([
        ["approval", /^Review/],
        ["direct", /^Edit/],
    ] as const)("checks only the %s option", async (mode, name) => {
        const EditApplyModeMenu = await loadEditApplyModeMenu();
        const user = userEvent.setup();
        render(<EditApplyModeMenu mode={mode} onModeChange={vi.fn()} />);
        screen.getByRole("button", { name: "Choose how edits are applied" }).focus();
        await user.keyboard("{Enter}");

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName(name);
    });

    it("keeps every icon in the options, including the check, aria-hidden", async () => {
        const EditApplyModeMenu = await loadEditApplyModeMenu();
        const user = userEvent.setup();
        render(<EditApplyModeMenu mode="direct" onModeChange={vi.fn()} />);
        screen.getByRole("button", { name: "Choose how edits are applied" }).focus();
        await user.keyboard("{Enter}");

        const items = screen.getAllByRole("menuitemradio");
        const selectedIcons = checked()[0].querySelectorAll("svg");
        // The mode icon plus the check mark.
        expect(selectedIcons.length).toBe(2);
        for (const item of items) {
            for (const svg of item.querySelectorAll("svg")) {
                expect(svg).toHaveAttribute("aria-hidden", "true");
            }
        }
    });

    it("still reports the chosen mode by keyboard", async () => {
        const EditApplyModeMenu = await loadEditApplyModeMenu();
        const onModeChange = vi.fn();
        const user = userEvent.setup();
        render(<EditApplyModeMenu mode="approval" onModeChange={onModeChange} />);
        screen.getByRole("button", { name: "Choose how edits are applied" }).focus();
        await user.keyboard("{Enter}");

        screen.getByRole("menuitemradio", { name: /^Edit/ }).focus();
        await user.keyboard("{Enter}");
        expect(onModeChange).toHaveBeenCalledWith("direct");
    });
});

describe("add-in ModalSelect selection state", () => {
    async function openSelect(value: string, onChange = vi.fn()) {
        const ModalSelect = await loadModalSelect();
        const user = userEvent.setup();
        render(
            <ModalSelect
                id="tone"
                aria-label="Tone"
                value={value}
                options={["Formal", { value: "plain", label: "Plain English" }, "Concise"]}
                onChange={onChange}
            />,
        );
        screen.getByRole("button", { name: "Tone" }).focus();
        await user.keyboard("{Enter}");
        return { user, onChange };
    }

    it("checks the current value and only that value", async () => {
        await openSelect("plain");

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("Plain English");
    });

    it("checks nothing for an empty value", async () => {
        await openSelect("");

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
        expect(checked()).toHaveLength(0);
    });

    it("still reports the chosen option by keyboard", async () => {
        const { user, onChange } = await openSelect("Formal");

        screen.getByRole("menuitemradio", { name: "Concise" }).focus();
        await user.keyboard("{Enter}");
        expect(onChange).toHaveBeenCalledWith("Concise");
    });
});
