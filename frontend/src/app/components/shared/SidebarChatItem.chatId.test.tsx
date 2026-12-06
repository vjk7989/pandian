import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarChatItem } from "./SidebarChatItem";
import type { Chat } from "@/app/components/shared/types";

// e2e/chat-management.spec.ts finds the chat it created by data-chat-id, so
// every row must carry its own chat's id, verbatim, in every state.

const renameChat = vi.fn();
const deleteChat = vi.fn();
const leaveChat = vi.fn();
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/app/contexts/ChatHistoryContext", () => ({
    useChatHistoryContext: () => ({ renameChat, deleteChat, leaveChat }),
}));
vi.mock("@/app/components/assistant/ChatAccessModal", () => ({
    ChatAccessModal: ({ open }: { open: boolean }) =>
        open ? <div>Chat access modal</div> : null,
}));

const ROW = '[data-slot="sidebar-chat-row"]';

function chat(overrides: Partial<Chat>): Chat {
    return {
        id: "chat-1",
        project_id: null,
        title: "Quarterly filing",
        user_id: "someone-else",
        created_at: new Date().toISOString(),
        is_owner: true,
        ...overrides,
    } as Chat;
}

// An attribute selector with the value quoted and escaped, the way a test
// would build one for an arbitrary id.
function byChatId(id: string): string {
    const escaped = id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `[data-chat-id="${escaped}"]`;
}

function openMenu(title: string) {
    // Radix opens on pointerdown, not click.
    const trigger = screen.getByRole("button", { name: `Actions for ${title}` });
    fireEvent.pointerDown(
        trigger,
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    fireEvent.click(trigger);
}

beforeEach(() => {
    vi.clearAllMocks();
    renameChat.mockResolvedValue(undefined);
    deleteChat.mockResolvedValue(undefined);
    leaveChat.mockResolvedValue(undefined);
});

describe("SidebarChatItem data-chat-id", () => {
    it("renders a UUID id verbatim on the row", () => {
        const id = "3f2b8c1e-9a4d-4e7f-8b6a-0c1d2e3f4a5b";
        const { container } = render(
            <SidebarChatItem chat={chat({ id })} isActive onSelect={vi.fn()} />,
        );
        const row = container.querySelector(ROW)!;
        expect(row).toHaveAttribute("data-chat-id", id);
        expect(container.querySelectorAll(byChatId(id))).toHaveLength(1);
        expect(container.querySelector(byChatId(id))).toBe(row);
    });

    it.each([
        ["quotes and brackets", `a"b'c[d]e`],
        ["spaces and slashes", "chat 1/2\\3"],
        ["non-ASCII", "chat-é-漢字-✓"],
        ["selector syntax", "x] , [data-slot"],
    ])("renders an id with %s verbatim", (_label, id) => {
        const { container } = render(
            <SidebarChatItem chat={chat({ id })} isActive onSelect={vi.fn()} />,
        );
        const row = container.querySelector(ROW)!;
        expect(row.getAttribute("data-chat-id")).toBe(id);
        expect(container.querySelectorAll(byChatId(id))).toHaveLength(1);
    });

    it("puts the attribute on the row only, not on its children", () => {
        const { container } = render(
            <SidebarChatItem chat={chat({})} isActive onSelect={vi.fn()} />,
        );
        const tagged = container.querySelectorAll("[data-chat-id]");
        expect(tagged).toHaveLength(1);
        expect(tagged[0]).toBe(container.querySelector(ROW));
    });

    it("gives each row in one list its own id, so an id selects exactly one row", () => {
        const { container } = render(
            <div>
                <SidebarChatItem
                    chat={chat({ id: "chat-1", title: "First chat" })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
                <SidebarChatItem
                    chat={chat({ id: "chat-2", title: "Second chat" })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
            </div>,
        );
        const rows = container.querySelectorAll(ROW);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toHaveAttribute("data-chat-id", "chat-1");
        expect(rows[1]).toHaveAttribute("data-chat-id", "chat-2");

        const second = container.querySelectorAll<HTMLElement>(byChatId("chat-2"));
        expect(second).toHaveLength(1);
        expect(
            within(second[0]).getByRole("button", { name: "Second chat" }),
        ).toBeInTheDocument();
        expect(
            within(second[0]).queryByRole("button", { name: "First chat" }),
        ).toBeNull();
    });

    it("does not let an id that is a prefix of another match both rows", () => {
        // An exact attribute match, not a prefix match: chat-1 must not
        // select chat-10.
        const { container } = render(
            <div>
                <SidebarChatItem
                    chat={chat({ id: "chat-10", title: "Ten" })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
                <SidebarChatItem
                    chat={chat({ id: "chat-1", title: "One" })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
            </div>,
        );
        const one = container.querySelectorAll<HTMLElement>(byChatId("chat-1"));
        expect(one).toHaveLength(1);
        expect(within(one[0]).getByRole("button", { name: "One" })).toBeInTheDocument();
    });

    it("keeps the id on the row while the rename modal is open", async () => {
        const { container } = render(
            <SidebarChatItem chat={chat({ id: "chat-7" })} isActive onSelect={vi.fn()} />,
        );
        openMenu("Quarterly filing");
        fireEvent.click(await screen.findByText("Rename"));
        await screen.findByLabelText("Chat title");

        expect(container.querySelectorAll(byChatId("chat-7"))).toHaveLength(1);
    });

    it("keeps the id on the row while its actions menu is open (the delete step)", async () => {
        const { container } = render(
            <SidebarChatItem chat={chat({ id: "chat-7" })} isActive={false} onSelect={vi.fn()} />,
        );
        openMenu("Quarterly filing");
        await screen.findByText("Delete");

        expect(container.querySelector(ROW)).toHaveAttribute("data-chat-id", "chat-7");
    });

    it("keeps the same id after the row re-renders with a new title", () => {
        const { container, rerender } = render(
            <SidebarChatItem chat={chat({ id: "chat-7" })} isActive onSelect={vi.fn()} />,
        );
        rerender(
            <SidebarChatItem
                chat={chat({ id: "chat-7", title: "Renamed title" })}
                isActive
                onSelect={vi.fn()}
            />,
        );
        const row = container.querySelector<HTMLElement>(ROW)!;
        expect(row).toHaveAttribute("data-chat-id", "chat-7");
        expect(within(row).getByRole("button", { name: "Renamed title" })).toBeInTheDocument();
    });

    it("follows the chat when a reused row is given a different chat", () => {
        const { container, rerender } = render(
            <SidebarChatItem chat={chat({ id: "chat-old" })} isActive onSelect={vi.fn()} />,
        );
        rerender(
            <SidebarChatItem chat={chat({ id: "chat-new" })} isActive onSelect={vi.fn()} />,
        );
        expect(container.querySelector(ROW)).toHaveAttribute("data-chat-id", "chat-new");
        expect(container.querySelector(byChatId("chat-old"))).toBeNull();
    });

    it.each(["loading", "complete"] as const)(
        "keeps the id while the response status is %s",
        (responseStatus) => {
            const { container } = render(
                <SidebarChatItem
                    chat={chat({ id: "chat-7" })}
                    isActive={false}
                    onSelect={vi.fn()}
                    responseStatus={responseStatus}
                />,
            );
            expect(container.querySelector(ROW)).toHaveAttribute("data-chat-id", "chat-7");
        },
    );

    it("carries the id on an untitled chat and on a row with no actions", () => {
        const { container } = render(
            <div>
                <SidebarChatItem
                    chat={chat({ id: "untitled", title: null })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
                <SidebarChatItem
                    chat={chat({ id: "no-actions", is_owner: undefined })}
                    isActive={false}
                    onSelect={vi.fn()}
                />
            </div>,
        );
        expect(container.querySelector(byChatId("untitled"))).toContainElement(
            screen.getByRole("button", { name: "Untitled chat" }),
        );
        const bare = container.querySelector(byChatId("no-actions"))!;
        expect(bare).not.toBeNull();
        // No role metadata, so no actions trigger: only the title button.
        expect(bare.querySelectorAll("button")).toHaveLength(1);
    });
});
