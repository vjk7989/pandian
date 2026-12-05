import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMyOrgInvitations } from "@/app/lib/pandianApi";
import { SettingsOverview } from "@/app/components/settings/SettingsOverview";
import SettingsLayout from "./layout";

// Single-user local mode removed Settings > Security. Neither the overview
// nor a section page's navigation may offer it, or anything named after a
// password, MFA, signing out or deleting the account.

vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
    })),
);

const nav = vi.hoisted(() => ({ pathname: "/settings", push: vi.fn() }));

vi.mock("next/navigation", () => ({
    usePathname: () => nav.pathname,
    useRouter: () => ({ push: nav.push }),
}));

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ isAuthenticated: true, authLoading: false, user: { id: "me" } }),
}));

vi.mock("@/app/lib/pandianApi", () => ({
    listMyOrgInvitations: vi.fn(),
}));

vi.mock("@/app/hooks/useMemberDataActions", () => ({
    useMemberDataActions: () => ({ canExport: true, canDelete: true }),
}));

const scope = vi.hoisted(() => ({ current: { kind: "personal" } as { kind: string; orgName?: string } }));
vi.mock("@/app/hooks/useWorkspaceSettingsScope", () => ({
    useWorkspaceSettingsScope: () => scope.current,
}));

const REMOVED_NAME = /security|password|multi-factor|mfa|two-factor|authenticator|sign[\s-]*out|log[\s-]*out|delete account|danger zone/i;

function expectNoRemovedSection() {
    for (const link of screen.queryAllByRole("link")) {
        expect(link.getAttribute("href") ?? "", link.outerHTML).not.toMatch(/^\/settings\/security(?=$|[/?#])/);
        expect(link.textContent ?? "").not.toMatch(REMOVED_NAME);
    }
    for (const control of [...screen.queryAllByRole("button"), ...screen.queryAllByRole("tab")]) {
        expect(control.textContent ?? "").not.toMatch(REMOVED_NAME);
    }
    expect(screen.queryByText(REMOVED_NAME)).toBeNull();
}

describe("Settings navigation in single-user mode", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        nav.pathname = "/settings";
        scope.current = { kind: "personal" };
        vi.mocked(listMyOrgInvitations).mockResolvedValue([]);
    });

    it("the overview lists no Security section", () => {
        render(
            <SettingsLayout>
                <SettingsOverview />
            </SettingsLayout>,
        );
        // Positive control: the overview did render its sections.
        expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute("href", "/settings/account");
        expectNoRemovedSection();
    });

    it.each([
        ["an organization's owner", { kind: "organization", orgName: "Acme LLP" }],
        ["a managed workspace", { kind: "managed", orgName: "Acme LLP" }],
    ])("the overview in %s lists no Security section either", (_who, current) => {
        scope.current = current;
        render(
            <SettingsLayout>
                <SettingsOverview />
            </SettingsLayout>,
        );
        expectNoRemovedSection();
    });

    it.each(["/settings/account", "/settings/appearance", "/settings/my-activity"])(
        "a section page (%s) offers no Security link",
        (pathname) => {
            nav.pathname = pathname;
            render(
                <SettingsLayout>
                    <p>Section body</p>
                </SettingsLayout>,
            );
            expect(screen.getByText("Section body")).toBeInTheDocument();
            expectNoRemovedSection();
        },
    );
});
