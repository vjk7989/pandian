import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
    Dropdown,
    DropdownAtPoint,
    DropdownCheckboxItem,
    DropdownContent,
    DropdownItem,
    DropdownRadioGroup,
    DropdownRadioItem,
    DropdownSurface,
    DropdownTrigger,
} from "./dropdown";

describe("dropdown", () => {
    it("keeps a rapidly reopened non-modal menu open through delayed close autofocus", async () => {
        render(
            <Dropdown defaultOpen modal={false}>
                <DropdownTrigger>Options</DropdownTrigger>
                <DropdownContent>
                    <DropdownItem>First option</DropdownItem>
                </DropdownContent>
            </Dropdown>,
        );
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        fireEvent.click(screen.getByRole("menuitem", { name: "First option" }));
        fireEvent.pointerDown(
            screen.getByRole("button", { name: "Options" }),
            new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
        );
        expect(screen.getByRole("menu")).toBeInTheDocument();
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(screen.getByRole("menu")).toBeInTheDocument();

        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Options" })).toHaveFocus();
    });

    it("uses the floating liquid-glass material for its open menu", () => {
        render(
            <Dropdown open>
                <DropdownTrigger>Options</DropdownTrigger>
                <DropdownContent data-testid="dropdown-content">
                    <DropdownItem>First option</DropdownItem>
                </DropdownContent>
            </Dropdown>,
        );

        expect(screen.getByTestId("dropdown-content")).toHaveClass(
            "liquid-glass-float",
            "theme-dropdown-surface",
        );
    });

    it("stacks at z-250 by default and lets a caller override it", () => {
        render(
            <>
                <Dropdown open>
                    <DropdownTrigger>Default</DropdownTrigger>
                    <DropdownContent data-testid="default">
                        <DropdownItem>One</DropdownItem>
                    </DropdownContent>
                </Dropdown>
                <Dropdown open>
                    <DropdownTrigger>Override</DropdownTrigger>
                    <DropdownContent data-testid="override" className="z-40">
                        <DropdownItem>Two</DropdownItem>
                    </DropdownContent>
                </Dropdown>
                <DropdownSurface data-testid="surface" />
            </>,
        );

        expect(screen.getByTestId("default")).toHaveClass("z-[250]");
        expect(screen.getByTestId("surface")).toHaveClass("z-[250]");
        expect(screen.getByTestId("override")).toHaveClass("z-40");
        expect(screen.getByTestId("override")).not.toHaveClass("z-[250]");
    });

    it("marks selected and destructive items and gives items a focus ring", () => {
        render(
            <Dropdown open>
                <DropdownTrigger>Options</DropdownTrigger>
                <DropdownContent>
                    <DropdownItem selected>Current</DropdownItem>
                    <DropdownItem variant="destructive">Delete</DropdownItem>
                    <DropdownCheckboxItem checked>Shown</DropdownCheckboxItem>
                </DropdownContent>
            </Dropdown>,
        );

        const current = screen.getByRole("menuitemradio", { name: "Current" });
        expect(current).toHaveAttribute("data-selected", "true");
        expect(current).toHaveClass(
            "theme-dropdown-item",
            "focus-visible:ring-2",
        );
        expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveClass(
            "text-red-600",
        );
        expect(
            screen.getByRole("menuitemcheckbox", { name: "Shown" }),
        ).toHaveAttribute("aria-checked", "true");
    });

    it("spaces rows 4px apart and keeps every focus ring inset", () => {
        render(
            <Dropdown open>
                <DropdownTrigger>Options</DropdownTrigger>
                <DropdownContent data-testid="content">
                    <DropdownItem>One</DropdownItem>
                    <DropdownRadioGroup data-testid="group" value="a">
                        <DropdownRadioItem value="a">A</DropdownRadioItem>
                    </DropdownRadioGroup>
                </DropdownContent>
            </Dropdown>,
        );

        const content = screen.getByTestId("content");
        expect(content).toHaveClass("flex", "flex-col", "gap-1");
        expect(screen.getByTestId("group")).toHaveClass("flex-col", "gap-1");
        // Enforced on the surface, so controls with their own offset ring
        // are inset too.
        expect(content.className).toContain("focus-visible:ring-inset");
        expect(content.className).toContain("focus-visible:ring-offset-0");
        for (const role of ["menuitem", "menuitemradio"]) {
            expect(screen.getByRole(role)).toHaveClass(
                "focus-visible:ring-inset",
            );
        }
    });

    it("opens a menu at a point and reports when it is dismissed", () => {
        const onClose = vi.fn();
        const onSelect = vi.fn();
        render(
            <DropdownAtPoint point={{ x: 120, y: 80 }} onClose={onClose}>
                <DropdownItem onSelect={onSelect}>Rename</DropdownItem>
            </DropdownAtPoint>,
        );

        fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));

        expect(onSelect).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it("closes a menu at a point on Escape", () => {
        const onClose = vi.fn();
        render(
            <DropdownAtPoint point={{ x: 0, y: 0 }} onClose={onClose}>
                <DropdownItem>Rename</DropdownItem>
            </DropdownAtPoint>,
        );

        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

        expect(onClose).toHaveBeenCalledOnce();
    });

    it("leaves a press on its own trigger to the trigger, and dismisses on any other", async () => {
        const onOpenChange = vi.fn();
        render(
            <>
                <Dropdown open modal={false} onOpenChange={onOpenChange}>
                    <DropdownTrigger>Options</DropdownTrigger>
                    <DropdownContent>
                        <DropdownItem>First option</DropdownItem>
                    </DropdownContent>
                </Dropdown>
                <button type="button">Elsewhere</button>
            </>,
        );
        // The menu starts listening for outside presses a tick after it opens.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        const press = (name: string) =>
            fireEvent.pointerDown(
                screen.getByText(name),
                new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
            );

        // The trigger answers its own press by toggling: one call, not also
        // a dismissal. Two would shut a menu the same press had just
        // reopened while it was still animating closed.
        press("Options");
        expect(onOpenChange).toHaveBeenCalledTimes(1);
        expect(onOpenChange).toHaveBeenLastCalledWith(false);

        onOpenChange.mockClear();
        press("Elsewhere");
        expect(onOpenChange).toHaveBeenCalledTimes(1);
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
    });
});

describe("dropdown item selection state", () => {
    const menu = (selected: string | null, options?: { plain?: boolean }) => (
        <Dropdown open>
            <DropdownTrigger>Choose</DropdownTrigger>
            <DropdownContent>
                {["Alpha", "Beta", "Gamma"].map((label) => (
                    <DropdownItem
                        key={label}
                        {...(options?.plain ? {} : { selected: label === selected })}
                    >
                        {label}
                    </DropdownItem>
                ))}
            </DropdownContent>
        </Dropdown>
    );

    it("exposes the selected item as a checked menuitemradio and the others as unchecked", () => {
        render(menu("Beta"));

        expect(screen.getByRole("menuitemradio", { name: "Beta" })).toHaveAttribute("aria-checked", "true");
        expect(screen.getByRole("menuitemradio", { name: "Alpha" })).toHaveAttribute("aria-checked", "false");
        expect(screen.getByRole("menuitemradio", { name: "Gamma" })).toHaveAttribute("aria-checked", "false");
        expect(screen.queryByRole("menuitem")).toBeNull();
    });

    it("updates the state when the selection changes", () => {
        const { rerender } = render(menu("Alpha"));
        expect(screen.getByRole("menuitemradio", { name: "Alpha" })).toHaveAttribute("aria-checked", "true");

        rerender(menu("Gamma"));

        expect(screen.getByRole("menuitemradio", { name: "Alpha" })).toHaveAttribute("aria-checked", "false");
        expect(screen.getByRole("menuitemradio", { name: "Gamma" })).toHaveAttribute("aria-checked", "true");
    });

    it("keeps a menu with nothing selected as a set of unchecked radios", () => {
        render(menu(null));
        for (const label of ["Alpha", "Beta", "Gamma"]) {
            expect(screen.getByRole("menuitemradio", { name: label })).toHaveAttribute("aria-checked", "false");
        }
    });

    it("leaves a non-selectable menu as plain menuitems with no aria-checked", () => {
        render(menu(null, { plain: true }));

        for (const label of ["Alpha", "Beta", "Gamma"]) {
            const item = screen.getByRole("menuitem", { name: label });
            expect(item).not.toHaveAttribute("aria-checked");
            expect(item).not.toHaveAttribute("data-selected");
        }
        expect(screen.queryByRole("menuitemradio")).toBeNull();
    });

    it("still selects by keyboard and fires onSelect", () => {
        const onSelect = vi.fn();
        render(
            <Dropdown open>
                <DropdownTrigger>Choose</DropdownTrigger>
                <DropdownContent>
                    <DropdownItem selected={false} onSelect={onSelect}>
                        Alpha
                    </DropdownItem>
                </DropdownContent>
            </Dropdown>,
        );
        const item = screen.getByRole("menuitemradio", { name: "Alpha" });
        item.focus();
        fireEvent.keyDown(item, { key: "Enter" });
        expect(onSelect).toHaveBeenCalledTimes(1);
    });
});
