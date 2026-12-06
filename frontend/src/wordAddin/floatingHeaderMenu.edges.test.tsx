/**
 * Edge cases for the add-in FloatingHeader section menu and the `@icons`
 * alias the frontend Vitest uses to load it.
 *
 * The add-in sources are loaded through a dynamic import whose specifier is
 * cast to string, so the frontend typecheck does not follow them. The chat
 * history dropdown needs workspace and API context this menu does not, so it
 * is replaced by an empty stub.
 */
import { existsSync } from "node:fs";
import path from "node:path";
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

const FRONTEND_ROOT = path.resolve(__dirname, "../..") + path.sep;
const ICONS_DIR = path.resolve(__dirname, "../../public/icons") + path.sep;
const toPosix = (value: string) => value.replace(/\\/g, "/");

// The icons FloatingHeader imports through the alias.
const HEADER_ICONS = [
    "features/chat.svg",
    "features/quick-actions.svg",
    "features/workflow.svg",
    "features/chat-history.svg",
    "settings.svg",
];

type AliasEntry = { find: string | RegExp; replacement: string };

async function loadIconsAlias(): Promise<AliasEntry> {
    const mod = (await import("../../vitest.config.mts" as string)) as {
        default: { resolve?: { alias?: AliasEntry[] } };
    };
    const aliases = mod.default.resolve?.alias ?? [];
    const matches = aliases.filter((entry) =>
        toPosix(entry.replacement).includes("/public/icons/"),
    );
    expect(matches).toHaveLength(1);
    return matches[0];
}

describe("add-in FloatingHeader section menu edges", () => {
    it("checks no item and still renders every item for a section no item matches", async () => {
        const FloatingHeader = await loadFloatingHeader();
        render(<FloatingHeader {...props("unknown" as Section)} />);
        await openMenu();

        const items = screen.getAllByRole("menuitemradio");
        expect(items).toHaveLength(5);
        expect(checked()).toHaveLength(0);
        for (const item of items) {
            expect(item).toHaveAttribute("aria-checked", "false");
        }
    });

    it("selects the focused item with Enter", async () => {
        const FloatingHeader = await loadFloatingHeader();
        const onSectionChange = vi.fn();
        render(<FloatingHeader {...props("chat", onSectionChange)} />);
        const user = await openMenu();

        screen.getByRole("menuitemradio", { name: "Workflows" }).focus();
        await user.keyboard("{Enter}");
        expect(onSectionChange).toHaveBeenCalledTimes(1);
        expect(onSectionChange).toHaveBeenCalledWith("workflows");
    });

    it("selects the focused item with Space", async () => {
        const FloatingHeader = await loadFloatingHeader();
        const onSectionChange = vi.fn();
        render(<FloatingHeader {...props("chat", onSectionChange)} />);
        const user = await openMenu();

        screen.getByRole("menuitemradio", { name: "Chat History" }).focus();
        await user.keyboard(" ");
        expect(onSectionChange).toHaveBeenCalledTimes(1);
        expect(onSectionChange).toHaveBeenCalledWith("history");
    });

    it("re-reports the current section when it is selected again and closes the menu", async () => {
        const FloatingHeader = await loadFloatingHeader();
        const onSectionChange = vi.fn();
        render(<FloatingHeader {...props("settings", onSectionChange)} />);
        const user = await openMenu();

        await user.click(screen.getByRole("menuitemradio", { name: "Settings" }));
        expect(onSectionChange).toHaveBeenCalledTimes(1);
        expect(onSectionChange).toHaveBeenCalledWith("settings");
        expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
        expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument();
    });

    it("renders each item icon from a non-empty @icons URL", async () => {
        const FloatingHeader = await loadFloatingHeader();
        render(<FloatingHeader {...props("chat")} />);
        await openMenu();

        for (const item of screen.getAllByRole("menuitemradio")) {
            const src = item.querySelector("img")?.getAttribute("src") ?? "";
            expect(src).toMatch(/icons\/.+\.svg/);
        }
    });
});

describe("frontend Vitest @icons alias", () => {
    it("resolves a real icon FloatingHeader uses to a string URL under public/icons", async () => {
        const mod = (await import("@icons/features/chat.svg" as string)) as {
            default: unknown;
        };
        expect(typeof mod.default).toBe("string");
        expect(mod.default as string).toMatch(/icons\/features\/chat\.svg$/);
    });

    it("maps every header icon to an existing file under frontend/public/icons", async () => {
        const alias = await loadIconsAlias();
        const find = alias.find as RegExp;
        for (const icon of HEADER_ICONS) {
            const specifier = `@icons/${icon}`;
            expect(find.test(specifier)).toBe(true);
            const target = specifier.replace(find, alias.replacement);
            expect(toPosix(target)).toBe(toPosix(ICONS_DIR + icon));
            expect(existsSync(target)).toBe(true);
        }
    });

    it("keeps the replacement inside the frontend package", async () => {
        const alias = await loadIconsAlias();
        expect(toPosix(alias.replacement).startsWith(toPosix(FRONTEND_ROOT))).toBe(true);
    });

    it.each([
        "@iconsfoo/x",
        "@icons-extra/x.svg",
        "@icons",
        "icons/settings.svg",
        "lucide-react/icons/x",
        "some-icons-package",
        "@/public/icons/settings.svg",
        "./@icons/settings.svg",
        "../frontend/public/icons/settings.svg",
    ])("does not capture %s", async (specifier) => {
        const alias = await loadIconsAlias();
        expect(alias.find).toBeInstanceOf(RegExp);
        expect((alias.find as RegExp).test(specifier)).toBe(false);
    });
});
