/**
 * BK-2: ModalSelect's open menu exposes the current value as the one checked
 * menuitemradio.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ModalSelect } from "./ModalSelect";

const checked = () =>
    screen
        .queryAllByRole("menuitemradio")
        .filter((item) => item.getAttribute("aria-checked") === "true");

describe("ModalSelect selection state", () => {
    it("checks the current value and only that value", () => {
        render(
            <ModalSelect
                id="language"
                value="French"
                options={["English", "French", "German"]}
                onChange={vi.fn()}
                open
            />,
        );

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("French");
        expect(screen.getByRole("menuitemradio", { name: "English" })).toHaveAttribute(
            "aria-checked",
            "false",
        );
    });

    it("checks an object option with a suffix under its full accessible name", () => {
        render(
            <ModalSelect
                id="plan"
                value="pro"
                options={[
                    { value: "free", label: "Free" },
                    { value: "pro", label: "Pro", suffix: "(current)" },
                ]}
                onChange={vi.fn()}
                open
            />,
        );

        expect(
            screen.getByRole("menuitemradio", { name: "Pro (current)" }),
        ).toHaveAttribute("aria-checked", "true");
        expect(checked()).toHaveLength(1);
    });

    it("checks nothing for an empty value", () => {
        render(
            <ModalSelect
                id="language"
                value=""
                options={["English", "French"]}
                onChange={vi.fn()}
                open
            />,
        );

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
        expect(checked()).toHaveLength(0);
    });

    it("checks nothing for a value that is not one of the options", () => {
        render(
            <ModalSelect
                id="language"
                value="Klingon"
                options={["English", "French"]}
                onChange={vi.fn()}
                open
            />,
        );

        expect(checked()).toHaveLength(0);
    });

    it("moves the checked option when the value changes", () => {
        const { rerender } = render(
            <ModalSelect id="l" value="English" options={["English", "French"]} onChange={vi.fn()} open />,
        );
        expect(checked()[0]).toHaveAccessibleName("English");

        rerender(
            <ModalSelect id="l" value="French" options={["English", "French"]} onChange={vi.fn()} open />,
        );
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("French");
    });

    it("still reports the chosen option on click and by keyboard", () => {
        const onChange = vi.fn();
        render(
            <ModalSelect
                id="language"
                value="English"
                options={["English", "French", "German"]}
                onChange={onChange}
                open
            />,
        );

        fireEvent.click(screen.getByRole("menuitemradio", { name: "French" }));
        expect(onChange).toHaveBeenLastCalledWith("French");

        const german = screen.getByRole("menuitemradio", { name: "German" });
        german.focus();
        fireEvent.keyDown(german, { key: "Enter" });
        expect(onChange).toHaveBeenLastCalledWith("German");
    });

    it("renders no menu while disabled, even when asked to be open", () => {
        render(
            <ModalSelect
                id="language"
                value="English"
                options={["English", "French"]}
                onChange={vi.fn()}
                open
                disabled
            />,
        );

        expect(screen.queryByRole("menu")).toBeNull();
        expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
    });
});
