import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "./page";

// Settings > Account in single-user local mode: the display name, photo and
// plan stay; the email is shown read-only; there is no Danger Zone, sign-out,
// password or email-change control. It must also cope with a profile that
// has not loaded yet or has no photo or plan.

type Profile = { displayName?: string | null; profilePhoto?: string | null; tier?: string | null } | null;

const state = vi.hoisted(() => ({
    user: { id: "user-1", email: "local@pandian.local" } as { id: string; email: string } | null,
    profile: null as Profile,
    loading: false,
    updateDisplayName: vi.fn(),
    updateProfilePhoto: vi.fn(),
}));

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: state.user }),
}));

vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({
        profile: state.profile,
        loading: state.loading,
        updateDisplayName: state.updateDisplayName,
        updateProfilePhoto: state.updateProfilePhoto,
    }),
}));

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";

const section = (id: string) => {
    const heading = document.getElementById(id);
    expect(heading, `#${id}`).not.toBeNull();
    return heading!.closest("section") as HTMLElement;
};

describe("Settings > Account (single-user)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.user = { id: "user-1", email: "local@pandian.local" };
        state.profile = { displayName: "Alex", profilePhoto: PHOTO, tier: "pro" };
        state.loading = false;
        state.updateDisplayName.mockResolvedValue(true);
        state.updateProfilePhoto.mockResolvedValue(true);
    });

    it("shows the display name, the photo control and the plan", () => {
        render(<SettingsPage />);
        expect(screen.getByLabelText("Display Name")).toHaveValue("Alex");
        expect(screen.getByText("Profile photo")).toBeInTheDocument();
        // A saved photo is edited, not uploaded again.
        expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
        expect(within(section("usage-plan")).getByText("pro")).toBeInTheDocument();
    });

    it("shows the email as text only: no input, no button, no link", () => {
        render(<SettingsPage />);
        const email = section("email");
        expect(within(email).getByText("local@pandian.local").tagName).toBe("P");
        expect(within(email).queryByRole("textbox")).toBeNull();
        expect(within(email).queryByRole("button")).toBeNull();
        expect(within(email).queryByRole("link")).toBeNull();
        expect(screen.queryByDisplayValue("local@pandian.local")).toBeNull();
        expect(screen.queryByRole("button", { name: /email/i })).toBeNull();
    });

    it("has no Danger Zone, delete, sign-out, password or MFA control", () => {
        const { container } = render(<SettingsPage />);
        expect(document.getElementById("danger-zone")).toBeNull();
        expect(screen.queryByText(/danger zone/i)).toBeNull();
        expect(
            screen.queryByRole("button", { name: /delete|sign ?out|log ?out|password|authenticator|two-factor|mfa/i }),
        ).toBeNull();
        expect(container.querySelector('input[type="password"]')).toBeNull();
        expect(container.textContent).not.toMatch(/sign ?(in|out)|log ?(in|out)|password|authenticator/i);
        // Only the name is editable (the photo's file input is hidden behind its button).
        expect(screen.getAllByRole("textbox")).toHaveLength(1);
    });

    it("keeps every anchor Settings search links to", () => {
        render(<SettingsPage />);
        for (const id of ["profile", "email", "usage-plan"]) {
            expect(document.getElementById(id), `#${id}`).not.toBeNull();
        }
    });

    it("works when the profile has no photo and no plan", () => {
        state.profile = { displayName: "Alex", profilePhoto: null, tier: null };
        render(<SettingsPage />);
        expect(screen.getByRole("button", { name: "Upload photo" })).toBeInTheDocument();
        expect(within(section("usage-plan")).getByText("Free")).toBeInTheDocument();
        expect(screen.getByText("local@pandian.local")).toBeInTheDocument();
    });

    it("treats an empty plan as Free", () => {
        state.profile = { displayName: "Alex", tier: "" };
        render(<SettingsPage />);
        expect(within(section("usage-plan")).getByText("Free")).toBeInTheDocument();
    });

    it("renders before the profile loads, with an empty name and the Free plan", () => {
        state.profile = null;
        state.loading = true;
        render(<SettingsPage />);
        expect(screen.getByLabelText("Display Name")).toHaveValue("");
        expect(within(section("usage-plan")).getByText("Free")).toBeInTheDocument();
        expect(screen.getByText("local@pandian.local")).toBeInTheDocument();
    });

    it("renders nothing without a user", () => {
        state.user = null;
        const { container } = render(<SettingsPage />);
        expect(container).toBeEmptyDOMElement();
    });

    it("shows a long unbroken email in full and lets it wrap", () => {
        const long = `${"a".repeat(120)}@${"very-long-subdomain.".repeat(4)}example.test`;
        state.user = { id: "user-1", email: long };
        render(<SettingsPage />);
        const email = screen.getByText(long);
        expect(email.textContent).toBe(long);
        expect(email).toHaveClass("break-all");
        expect(email).not.toHaveClass("truncate");
    });
});
