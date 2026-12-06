/**
 * Edge cases for DropdownItem's single-choice semantics (BK-2): an item given
 * `selected` is a menuitemradio whose aria-checked mirrors the prop; an item
 * without it stays a plain menuitem.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
    Dropdown,
    DropdownCheckboxItem,
    DropdownContent,
    DropdownItem,
    DropdownTrigger,
} from "./dropdown";

function Menu({ children }: { children: ReactNode }) {
    return (
        <Dropdown open>
            <DropdownTrigger>Choose</DropdownTrigger>
            <DropdownContent>{children}</DropdownContent>
        </Dropdown>
    );
}

describe("DropdownItem selected prop: presence vs absence", () => {
    it("treats an explicit selected={undefined} exactly like an omitted prop", () => {
        render(
            <Menu>
                <DropdownItem selected={undefined}>Explicit</DropdownItem>
                <DropdownItem>Omitted</DropdownItem>
            </Menu>,
        );

        for (const name of ["Explicit", "Omitted"]) {
            const item = screen.getByRole("menuitem", { name });
            expect(item).not.toHaveAttribute("aria-checked");
            expect(item).not.toHaveAttribute("data-selected");
        }
        expect(screen.queryByRole("menuitemradio")).toBeNull();
    });

    it("makes selected={false} a radio with aria-checked=\"false\" and no data-selected", () => {
        render(
            <Menu>
                <DropdownItem selected={false}>Off</DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "Off" });
        expect(item).toHaveAttribute("aria-checked", "false");
        expect(item).not.toHaveAttribute("data-selected");
        expect(screen.queryByRole("menuitem")).toBeNull();
    });

    it("makes selected={true} a radio with aria-checked=\"true\" and data-selected", () => {
        render(
            <Menu>
                <DropdownItem selected>On</DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "On" });
        expect(item).toHaveAttribute("aria-checked", "true");
        expect(item).toHaveAttribute("data-selected", "true");
    });

    it("does not also report selection through aria-selected or aria-current", () => {
        render(
            <Menu>
                <DropdownItem selected>On</DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "On" });
        expect(item).not.toHaveAttribute("aria-selected");
        expect(item).not.toHaveAttribute("aria-current");
    });

    it("toggles between radio and plain item when the prop is added and removed", () => {
        const { rerender } = render(
            <Menu>
                <DropdownItem>Row</DropdownItem>
            </Menu>,
        );
        expect(screen.getByRole("menuitem", { name: "Row" })).not.toHaveAttribute("aria-checked");

        rerender(
            <Menu>
                <DropdownItem selected>Row</DropdownItem>
            </Menu>,
        );
        expect(screen.getByRole("menuitemradio", { name: "Row" })).toHaveAttribute("aria-checked", "true");

        rerender(
            <Menu>
                <DropdownItem selected={undefined}>Row</DropdownItem>
            </Menu>,
        );
        const back = screen.getByRole("menuitem", { name: "Row" });
        expect(back).not.toHaveAttribute("aria-checked");
        expect(back).not.toHaveAttribute("data-selected");
    });
});

describe("DropdownItem selected and disabled", () => {
    it("keeps a disabled selected item checked and marks it aria-disabled", () => {
        render(
            <Menu>
                <DropdownItem selected disabled>
                    Locked
                </DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "Locked" });
        expect(item).toHaveAttribute("aria-checked", "true");
        expect(item).toHaveAttribute("aria-disabled", "true");
    });

    it("keeps a disabled unselected item unchecked", () => {
        render(
            <Menu>
                <DropdownItem selected={false} disabled>
                    Locked
                </DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "Locked" });
        expect(item).toHaveAttribute("aria-checked", "false");
        expect(item).toHaveAttribute("aria-disabled", "true");
    });

    it("does not fire onSelect for a disabled selected item on click, Enter or Space", () => {
        const onSelect = vi.fn();
        render(
            <Menu>
                <DropdownItem selected disabled onSelect={onSelect}>
                    Locked
                </DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "Locked" });
        fireEvent.click(item);
        item.focus();
        fireEvent.keyDown(item, { key: "Enter" });
        fireEvent.keyDown(item, { key: " " });
        expect(onSelect).not.toHaveBeenCalled();
    });
});

describe("DropdownItem selection still fires onSelect", () => {
    it("fires onSelect on click for a radio item", () => {
        const onSelect = vi.fn();
        render(
            <Menu>
                <DropdownItem selected={false} onSelect={onSelect}>
                    Alpha
                </DropdownItem>
            </Menu>,
        );

        fireEvent.click(screen.getByRole("menuitemradio", { name: "Alpha" }));
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it("fires onSelect on Space for a radio item", () => {
        const onSelect = vi.fn();
        render(
            <Menu>
                <DropdownItem selected={false} onSelect={onSelect}>
                    Alpha
                </DropdownItem>
            </Menu>,
        );

        const item = screen.getByRole("menuitemradio", { name: "Alpha" });
        item.focus();
        fireEvent.keyDown(item, { key: " " });
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it("fires onSelect again on the already-selected item", () => {
        const onSelect = vi.fn();
        render(
            <Menu>
                <DropdownItem selected onSelect={onSelect}>
                    Current
                </DropdownItem>
            </Menu>,
        );

        fireEvent.click(screen.getByRole("menuitemradio", { name: "Current" }));
        expect(onSelect).toHaveBeenCalledTimes(1);
    });
});

describe("mixed menus", () => {
    it("keeps an action item without `selected` as a menuitem beside radio items", () => {
        const onAction = vi.fn();
        render(
            <Menu>
                <DropdownItem selected>Alpha</DropdownItem>
                <DropdownItem selected={false}>Beta</DropdownItem>
                <DropdownItem onSelect={onAction}>Manage options</DropdownItem>
            </Menu>,
        );

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
        const action = screen.getByRole("menuitem", { name: "Manage options" });
        expect(action).not.toHaveAttribute("aria-checked");
        expect(action).not.toHaveAttribute("data-selected");

        fireEvent.click(action);
        expect(onAction).toHaveBeenCalledTimes(1);
    });

    it("exposes exactly one checked radio when one of several is selected", () => {
        render(
            <Menu>
                {["A", "B", "C", "D"].map((label) => (
                    <DropdownItem key={label} selected={label === "C"}>
                        {label}
                    </DropdownItem>
                ))}
                <DropdownItem>Action</DropdownItem>
            </Menu>,
        );

        const checked = screen
            .getAllByRole("menuitemradio")
            .filter((item) => item.getAttribute("aria-checked") === "true");
        expect(checked).toHaveLength(1);
        expect(checked[0]).toHaveAccessibleName("C");
    });
});

describe("decorative check icons", () => {
    it("hides the checkbox item's check from assistive technology when checked, and renders none when unchecked", () => {
        render(
            <Menu>
                <DropdownCheckboxItem checked>Shown</DropdownCheckboxItem>
                <DropdownCheckboxItem checked={false}>Hidden</DropdownCheckboxItem>
            </Menu>,
        );

        const shown = screen.getByRole("menuitemcheckbox", { name: "Shown" });
        const shownIcons = shown.querySelectorAll("svg");
        expect(shownIcons.length).toBeGreaterThan(0);
        for (const svg of shownIcons) {
            expect(svg).toHaveAttribute("aria-hidden", "true");
        }

        const hidden = screen.getByRole("menuitemcheckbox", { name: "Hidden" });
        expect(hidden).toHaveAttribute("aria-checked", "false");
        for (const svg of hidden.querySelectorAll("svg")) {
            expect(svg).toHaveAttribute("aria-hidden", "true");
        }
    });
});
