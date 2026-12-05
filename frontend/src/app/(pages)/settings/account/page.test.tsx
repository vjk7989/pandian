import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "./page";

const state = vi.hoisted(() => ({
    updateDisplayName: vi.fn(),
    profile: { displayName: "Alex", organisation: "Example LLP" },
    user: { id: "user-1", email: "local@pandian.local" },
}));

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: state.user }),
}));

vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({
        profile: { ...state.profile, tier: "Free" },
        updateDisplayName: state.updateDisplayName,
    }),
}));

describe("SettingsPage (single-user local account)", () => {
    beforeEach(() => {
        state.updateDisplayName.mockReset();
        state.updateDisplayName.mockResolvedValue(true);
        state.profile = { displayName: "Alex", organisation: "Example LLP" };
    });

    it("keeps onboarding organisation out of account settings and places the photo below the name", () => {
        render(<SettingsPage />);
        expect(screen.queryByLabelText("Organisation")).not.toBeInTheDocument();
        expect(screen.queryByDisplayValue("Example LLP")).not.toBeInTheDocument();
        const name = screen.getByLabelText("Display Name");
        const photo = screen.getByText("Profile photo");
        expect(name.compareDocumentPosition(photo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("shows the address read-only, with no email change, sign-out or delete controls", () => {
        render(<SettingsPage />);
        expect(screen.getByText("local@pandian.local")).toBeInTheDocument();
        expect(screen.queryByPlaceholderText("Enter your email")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /sign out|log out|delete account/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/danger zone/i)).not.toBeInTheDocument();
    });

    it("auto-saves the name when it loses focus", async () => {
        const user = userEvent.setup();
        render(<SettingsPage />);
        const name = screen.getByPlaceholderText("Enter your name");
        await user.clear(name);
        await user.type(name, "Alex Chen");
        await user.tab();
        await waitFor(() => expect(state.updateDisplayName).toHaveBeenCalledWith("Alex Chen"));
    });

    it("reports a failed name save only through the notice", async () => {
        // updateDisplayName raises the notice itself; the field must not
        // repeat the failure inline.
        state.updateDisplayName.mockResolvedValue(false);
        const user = userEvent.setup();
        render(<SettingsPage />);
        const name = screen.getByPlaceholderText("Enter your name");
        await user.clear(name);
        await user.type(name, "Alex Chen");
        await user.tab();
        await waitFor(() => expect(state.updateDisplayName).toHaveBeenCalledWith("Alex Chen"));
        expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument();
    });

    it("allows an existing display name to be cleared", async () => {
        const user = userEvent.setup();
        render(<SettingsPage />);
        const name = screen.getByPlaceholderText("Enter your name");
        await user.clear(name);
        await user.tab();
        await waitFor(() => expect(state.updateDisplayName).toHaveBeenCalledWith(""));
        expect(screen.queryByText("Name is required.")).not.toBeInTheDocument();
    });
});
