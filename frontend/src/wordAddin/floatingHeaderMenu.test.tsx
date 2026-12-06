/**
 * The add-in's FloatingHeader section menu: one checked menuitemradio for the
 * current section, selection reports the item's value, icons are decorative.
 *
 * The add-in sources are loaded through a dynamic import whose specifier is
 * cast to string, so the frontend typecheck does not follow them. The chat
 * history dropdown needs workspace and API context this menu does not, so it
 * is replaced by an empty stub.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../word-addin/src/taskpane/components/history/ChatHistoryDropdown", () => ({
    ChatHistoryDropdown: () => null,
}));

type Section = "chat" | "actions" | "workflows" | "history" | "settings";
type FloatingHeaderProps = {
    section: Section;
    onSectionChange: (section: Section) => void;
    onNewChat: () => void;
    hasActiveChat: boolean;
    onSelectHistoryChat: () => void;
    wordDocumentId: string;
    wordChatStorage: "cloud" | "local";
    wordChatOwnerId: string;
};

async function loadFloatingHeader() {
    const mod = (await import(
        "../../../word-addin/src/taskpane/components/shell/FloatingHeader" as string
    )) as { FloatingHeader: ComponentType<FloatingHeaderProps> };
    return mod.FloatingHeader;
}

const LABELS = ["Assistant", "Chat History", "Quick Actions", "Workflows", "Settings"];

function props(section: Section, onSectionChange = vi.fn()): FloatingHeaderProps {
    return {
        section,
        onSectionChange,
        onNewChat: vi.fn(),
        hasActiveChat: false,
        onSelectHistoryChat: vi.fn(),
        wordDocumentId: "doc-1",
        wordChatStorage: "local",
        wordChatOwnerId: "user-1",
    };
}

const checked = () =>
    screen
        .getAllByRole("menuitemradio")
        .filter((item) => item.getAttribute("aria-checked") === "true");

async function openMenu() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    return user;
}

describe("add-in FloatingHeader section menu", () => {
    it("lists every section as a menuitemradio with only the current one checked", async () => {
        const FloatingHeader = await loadFloatingHeader();
        render(<FloatingHeader {...props("workflows")} />);
        await openMenu();

        const items = screen.getAllByRole("menuitemradio");
        expect(items.map((item) => item.textContent)).toEqual(LABELS);
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("Workflows");
    });

    it("moves the checked item when the current section changes", async () => {
        const FloatingHeader = await loadFloatingHeader();
        const { rerender } = render(<FloatingHeader {...props("chat")} />);
        const user = await openMenu();
        expect(checked()[0]).toHaveAccessibleName("Assistant");

        rerender(<FloatingHeader {...props("settings")} />);
        // Rerender keeps the menu open; if it closed, reopen it.
        if (screen.queryAllByRole("menuitemradio").length === 0) {
            await user.click(screen.getByRole("button", { name: "Open menu" }));
        }
        expect(checked()).toHaveLength(1);
        expect(checked()[0]).toHaveAccessibleName("Settings");
    });

    it("reports the selected item's value", async () => {
        const FloatingHeader = await loadFloatingHeader();
        const onSectionChange = vi.fn();
        render(<FloatingHeader {...props("chat", onSectionChange)} />);
        const user = await openMenu();

        await user.click(screen.getByRole("menuitemradio", { name: "Quick Actions" }));
        expect(onSectionChange).toHaveBeenCalledTimes(1);
        expect(onSectionChange).toHaveBeenCalledWith("actions");
    });

    it("hides the item icons from assistive technology", async () => {
        const FloatingHeader = await loadFloatingHeader();
        render(<FloatingHeader {...props("chat")} />);
        await openMenu();

        for (const item of screen.getAllByRole("menuitemradio")) {
            expect(item.querySelector("img")).toHaveAttribute("aria-hidden", "true");
            for (const svg of item.querySelectorAll("svg")) {
                expect(svg).toHaveAttribute("aria-hidden", "true");
            }
        }
    });
});
