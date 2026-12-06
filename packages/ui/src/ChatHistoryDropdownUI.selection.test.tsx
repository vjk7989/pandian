/**
 * BK-2: the chat history menu marks the chat on screen through ARIA
 * (menuitemradio + aria-checked), not colour alone.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
    ChatHistoryDropdownUI,
    type ChatHistoryDropdownItemUI,
    type ChatHistoryDropdownUIProps,
} from "./ChatHistoryDropdownUI";

function renderMenu(
    items: ChatHistoryDropdownItemUI[],
    props: Partial<ChatHistoryDropdownUIProps> = {},
) {
    const onSelect = vi.fn();
    const utils = render(
        <ChatHistoryDropdownUI
            open
            onOpenChange={vi.fn()}
            trigger={<button type="button">History</button>}
            items={items}
            onSelect={onSelect}
            query=""
            onQueryChange={vi.fn()}
            emptyLabel="No chats yet."
            {...props}
        />,
    );
    return { onSelect, ...utils };
}

const checkedItems = () =>
    screen
        .queryAllByRole("menuitemradio")
        .filter((item) => item.getAttribute("aria-checked") === "true");

// The real callers (ChatPanelHeader, the add-in's ChatHistoryDropdown) set
// `current` to a boolean on every row.
const rows = (currentId: string | null): ChatHistoryDropdownItemUI[] =>
    ["a", "b", "c"].map((id) => ({
        id,
        title: `Chat ${id.toUpperCase()}`,
        current: id === currentId,
    }));

describe("ChatHistoryDropdownUI selection state", () => {
    it("exposes exactly one checked row when one chat is current", () => {
        renderMenu(rows("b"));

        expect(screen.getAllByRole("menuitemradio")).toHaveLength(3);
        const checked = checkedItems();
        expect(checked).toHaveLength(1);
        expect(checked[0]).toHaveAccessibleName("Chat B");
        expect(checked[0]).toHaveAttribute("aria-current", "page");
    });

    it("exposes zero checked rows when no chat is current", () => {
        renderMenu(rows(null));

        expect(checkedItems()).toHaveLength(0);
        for (const item of screen.getAllByRole("menuitemradio")) {
            expect(item).toHaveAttribute("aria-checked", "false");
            expect(item).not.toHaveAttribute("aria-current");
        }
    });

    it("exposes zero checked rows when the rows carry no `current` at all", () => {
        renderMenu([
            { id: "a", title: "Chat A" },
            { id: "b", title: "Chat B" },
        ]);

        expect(checkedItems()).toHaveLength(0);
        for (const item of screen.getAllByRole("menuitem")) {
            expect(item).not.toHaveAttribute("aria-checked");
        }
    });

    it("moves the checked row when the current chat changes", () => {
        const { rerender, onSelect } = renderMenu(rows("a"));
        expect(checkedItems()[0]).toHaveAccessibleName("Chat A");

        rerender(
            <ChatHistoryDropdownUI
                open
                onOpenChange={vi.fn()}
                trigger={<button type="button">History</button>}
                items={rows("c")}
                onSelect={onSelect}
                query=""
                onQueryChange={vi.fn()}
                emptyLabel="No chats yet."
            />,
        );

        const checked = checkedItems();
        expect(checked).toHaveLength(1);
        expect(checked[0]).toHaveAccessibleName("Chat C");
    });

    it("keeps the current row checked while rows are disabled, and does not select", () => {
        const { onSelect } = renderMenu(rows("b"), { disabled: true });

        const current = screen.getByRole("menuitemradio", { name: "Chat B" });
        expect(current).toHaveAttribute("aria-checked", "true");
        expect(current).toHaveAttribute("aria-disabled", "true");

        fireEvent.click(current);
        fireEvent.click(screen.getByRole("menuitemradio", { name: "Chat A" }));
        expect(onSelect).not.toHaveBeenCalled();
    });

    it("still selects a row by keyboard", () => {
        const { onSelect } = renderMenu(rows("b"));

        const row = screen.getByRole("menuitemradio", { name: "Chat C" });
        row.focus();
        fireEvent.keyDown(row, { key: "Enter" });
        expect(onSelect).toHaveBeenCalledWith("c");
    });

    it("renders no radio rows for an empty list", () => {
        renderMenu([]);

        expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
        expect(screen.getByText("No chats yet.")).toBeInTheDocument();
    });
});
