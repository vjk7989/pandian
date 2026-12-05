import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listProjectsPage, listTabularReviews } from "@/app/lib/pandianApi";
import { organizationAreaName } from "@/app/lib/organizationAreaName";
import { AppSidebar } from "./AppSidebar";

// The account menu in single-user local mode: there is no session to end, so
// it holds Settings (and the active organization's settings) only. Every item
// is named and reachable from the keyboard.

type Org = { id: string; name: string; role: "owner" | "admin" | "member" };
const ACME: Org = { id: "org-acme", name: "Acme LLP", role: "owner" };

const state = vi.hoisted(() => ({
    workspaceId: "personal" as string | null,
    organizations: [] as Org[] | null,
    push: vi.fn(),
    user: { id: "menu-user", email: "alice@example.com" } as { id: string; email: string } | null,
    profile: { displayName: "Alice", tier: "Free" } as { displayName?: string; tier?: string } | null,
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: state.push }),
    usePathname: () => "/assistant",
}));

vi.mock("next/image", () => ({
    default: ({ className }: { className?: string }) => <span aria-hidden="true" className={className} />,
}));

vi.mock("@/app/lib/pandianApi", () => ({
    listProjectsPage: vi.fn(),
    listProjectChats: vi.fn(async () => []),
    listTabularReviews: vi.fn(async () => []),
    getTabularReviewHistoryStatuses: vi.fn(async () => []),
}));

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: state.user }),
}));

vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({ profile: state.profile }),
}));

vi.mock("@/app/contexts/ChatHistoryContext", () => ({
    useChatHistoryContext: () => ({
        chats: [],
        hasMoreChats: false,
        loadingMoreChats: false,
        loadMoreChats: vi.fn(),
        setCurrentChatId: vi.fn(),
    }),
}));

vi.mock("@/app/contexts/WorkspaceContext", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/contexts/WorkspaceContext")>()),
    useWorkspaceParam: () => state.workspaceId ?? undefined,
    useWorkspace: () => ({
        workspaceId: state.workspaceId,
        organizations: state.organizations,
        activeOrganization: state.organizations?.find((org) => org.id === state.workspaceId) ?? null,
        setWorkspace: vi.fn(),
        refreshOrganizations: vi.fn(),
    }),
}));

vi.mock("@pandian/ui", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@pandian/ui")>()),
    PandianIcon: () => <span aria-hidden="true" />,
}));

const REMOVED = /sign[\s-]*(in|out)|log[\s-]*(in|out)|password|security|delete account|authenticator/i;

const trigger = () => screen.getByRole("button", { name: "Account menu" });

beforeEach(() => {
    vi.clearAllMocks();
    state.workspaceId = "personal";
    state.organizations = [];
    state.user = { id: "menu-user", email: "alice@example.com" };
    state.profile = { displayName: "Alice", tier: "Free" };
    vi.mocked(listTabularReviews).mockResolvedValue([]);
    vi.mocked(listProjectsPage).mockResolvedValue([]);
});

describe("AppSidebar account menu (single-user)", () => {
    it("holds only Settings in Personal, every item named, none to sign out", async () => {
        const user = userEvent.setup();
        render(<AppSidebar isOpen onToggle={vi.fn()} />);
        await user.click(trigger());

        const items = await screen.findAllByRole("menuitem");
        expect(items.map((item) => item.textContent?.trim())).toEqual(["Settings"]);
        for (const item of items) {
            expect(item).toHaveAccessibleName(/\S/);
            expect(item.textContent ?? "").not.toMatch(REMOVED);
        }
    });

    it("adds the active organization's settings, and still nothing to sign out", async () => {
        state.organizations = [ACME];
        state.workspaceId = ACME.id;
        const user = userEvent.setup();
        render(<AppSidebar isOpen onToggle={vi.fn()} />);
        await user.click(trigger());

        const items = await screen.findAllByRole("menuitem");
        expect(items).toHaveLength(2);
        expect(items[0]).toHaveAccessibleName("Settings");
        expect(items[1]).toHaveAccessibleName(organizationAreaName(ACME.role));
        for (const item of items) expect(item.textContent ?? "").not.toMatch(REMOVED);
    });

    it("opens from the keyboard, moves between items and activates one", async () => {
        state.organizations = [ACME];
        state.workspaceId = ACME.id;
        const user = userEvent.setup();
        render(<AppSidebar isOpen onToggle={vi.fn()} />);

        trigger().focus();
        expect(trigger()).toHaveFocus();
        await user.keyboard("{Enter}");
        const items = await screen.findAllByRole("menuitem");
        expect(items).toHaveLength(2);

        // Opening from the keyboard focuses an item; arrow keys reach every
        // item and none of them leaves the menu.
        await waitFor(() => expect(items.some((item) => item === document.activeElement)).toBe(true));
        const visited = new Set<Element>([document.activeElement!]);
        for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowUp}"]) {
            await user.keyboard(key);
            visited.add(document.activeElement!);
        }
        expect([...visited].every((el) => items.includes(el as HTMLElement))).toBe(true);
        expect(visited.size).toBe(2);

        // Back to Settings and choose it.
        for (let i = 0; i < 4 && document.activeElement !== items[0]; i++) await user.keyboard("{ArrowUp}");
        expect(items[0]).toHaveFocus();
        await user.keyboard("{Enter}");
        expect(state.push).toHaveBeenCalledWith("/settings");
    });

    it("closes on Escape and returns focus to its trigger", async () => {
        const user = userEvent.setup();
        render(<AppSidebar isOpen onToggle={vi.fn()} />);
        trigger().focus();
        await user.keyboard("{Enter}");
        await screen.findByRole("menuitem", { name: "Settings" });
        await user.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
        await waitFor(() => expect(trigger()).toHaveFocus());
    });

    it("keeps its accessible name when the sidebar is collapsed", async () => {
        const user = userEvent.setup();
        render(<AppSidebar isOpen={false} onToggle={vi.fn()} />);
        expect(trigger()).toHaveAttribute("type", "button");
        expect(trigger()).toHaveAttribute("title", "alice@example.com");
        await user.click(trigger());
        const items = await screen.findAllByRole("menuitem");
        expect(items.map((item) => item.textContent?.trim())).toEqual(["Settings"]);
    });

    it("works for a profile with no display name (the menu is still named)", async () => {
        state.profile = null;
        const user = userEvent.setup();
        render(<AppSidebar isOpen onToggle={vi.fn()} />);
        expect(trigger()).toHaveAccessibleName("Account menu");
        await user.click(trigger());
        expect(await screen.findByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
    });

    it("shows no account menu without a user", () => {
        state.user = null;
        render(<AppSidebar isOpen onToggle={vi.fn()} />);
        expect(screen.queryByRole("button", { name: "Account menu" })).toBeNull();
    });
});
