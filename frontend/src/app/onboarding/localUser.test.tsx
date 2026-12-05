import { render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OnboardingGate } from "@/app/components/auth/OnboardingGate";
import OnboardingInvitationsPage from "./invitations/page";
import OnboardingModelsPage from "./models/page";
import OnboardingPracticePage from "./practice/page";
import OnboardingProfilePage from "./profile/page";

// Single-user local mode: the onboarding steps and the gate in front of the
// app no longer bounce a missing session to /login. With the local user they
// render; while the session is loading or has failed they wait on the loader
// (the (pages) layout owns the retry state) and never navigate to a removed
// sign-in page.

const REMOVED_AUTH = /^\/(login|signup|setup|forgot-password|reset-password|verify-mfa|auth\/callback)(?=$|[/?#])/;

const s = vi.hoisted(() => ({
    pathname: "/onboarding/profile",
    user: { id: "local-user", email: "local@pandian.local" } as { id: string; email: string } | null,
    authLoading: false,
    profile: null as Record<string, unknown> | null,
    profileLoading: false,
    push: vi.fn(),
    replace: vi.fn(),
    redirect: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => s.pathname,
    useRouter: () => ({ push: s.push, replace: s.replace, prefetch: vi.fn() }),
    redirect: s.redirect,
}));
vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: s.user, authLoading: s.authLoading, isAuthenticated: !!s.user, retrySession: vi.fn() }),
}));
vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({
        profile: s.profile,
        loading: s.profileLoading,
        reloadProfile: vi.fn(),
        updatePersonalisation: vi.fn(async () => true),
        completeOnboarding: vi.fn(async () => true),
        updateApiKey: vi.fn(async () => true),
        updateApiKeyEnabled: vi.fn(async () => true),
    }),
}));
vi.mock("@/app/lib/pandianApi", async (original) => ({
    ...(await original<typeof import("@/app/lib/pandianApi")>()),
    listMyOrgInvitations: vi.fn(async () => []),
    acceptOrgInvitation: vi.fn(),
    updateUserProfile: vi.fn(),
    listOrgs: vi.fn(async () => []),
    getOrgApiKeys: vi.fn(async () => ({ effective: {} })),
}));
vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: () => null,
    needsMfaVerification: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/app/components/settings/RouterSettingsSection", () => ({ RouterSettingsSection: () => null }));
vi.mock("@/app/components/site-logo", () => ({ SiteLogo: () => <div>Pandian</div> }));
vi.mock("@/app/components/shared/FullScreenLoader", () => ({
    FullScreenLoader: () => <div data-testid="loader">Loading</div>,
}));

const LOCAL_PROFILE = {
    displayName: "Local",
    organisation: "",
    onboardingComplete: false,
    jurisdiction: null,
    practiceSetting: null,
    professionalTitle: null,
    practiceAreas: [],
    apiKeys: {},
    apiKeySettings: {},
};

const PAGES: Array<[string, ComponentType]> = [
    ["/onboarding/profile", OnboardingProfilePage],
    ["/onboarding/practice", OnboardingPracticePage],
    ["/onboarding/invitations", OnboardingInvitationsPage],
    ["/onboarding/models", OnboardingModelsPage],
];

function authNavigations(): string[] {
    return [...s.push.mock.calls, ...s.replace.mock.calls, ...s.redirect.mock.calls]
        .map((c) => String(c[0]))
        .filter((t) => REMOVED_AUTH.test(t));
}

beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    s.user = { id: "local-user", email: "local@pandian.local" };
    s.authLoading = false;
    s.profile = { ...LOCAL_PROFILE };
    s.profileLoading = false;
});

describe("onboarding pages in single-user mode", () => {
    it.each(PAGES)("%s renders for the local user without a redirect", async (path, Page) => {
        s.pathname = path;
        render(<Page />);
        await waitFor(() => expect(screen.getByText("Pandian")).toBeInTheDocument());
        expect(screen.queryByTestId("loader")).not.toBeInTheDocument();
        expect(s.replace).not.toHaveBeenCalled();
        expect(authNavigations()).toEqual([]);
    });

    it.each(PAGES)("%s shows the retry state, with no redirect, when the session failed (no user)", async (path, Page) => {
        s.pathname = path;
        s.user = null;
        render(<Page />);
        expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
        // Give any effect a chance to fire.
        await new Promise((r) => setTimeout(r, 0));
        expect(s.push).not.toHaveBeenCalled();
        expect(s.replace).not.toHaveBeenCalled();
        expect(s.redirect).not.toHaveBeenCalled();
    });

    it.each(PAGES)("%s waits on the loader while the session is loading", (path, Page) => {
        s.pathname = path;
        s.user = null;
        s.authLoading = true;
        render(<Page />);
        expect(screen.getByTestId("loader")).toBeInTheDocument();
        expect(authNavigations()).toEqual([]);
    });
});

describe("OnboardingGate in single-user mode", () => {
    const gate = () =>
        render(
            <OnboardingGate>
                <div>App</div>
            </OnboardingGate>,
        );

    it("renders the app for a local user who finished onboarding", () => {
        s.pathname = "/assistant";
        s.profile = { ...LOCAL_PROFILE, onboardingComplete: true };
        gate();
        expect(screen.getByText("App")).toBeInTheDocument();
        expect(s.replace).not.toHaveBeenCalled();
    });

    it("renders its children with no redirect when there is no session user", async () => {
        s.pathname = "/assistant";
        s.user = null;
        s.profile = null;
        gate();
        expect(screen.getByText("App")).toBeInTheDocument();
        await new Promise((r) => setTimeout(r, 0));
        expect(s.replace).not.toHaveBeenCalled();
        expect(s.push).not.toHaveBeenCalled();
    });

    it("shows the loader while the profile loads, without redirecting", () => {
        s.pathname = "/assistant";
        s.profileLoading = true;
        gate();
        expect(screen.getByTestId("loader")).toBeInTheDocument();
        expect(s.replace).not.toHaveBeenCalled();
    });

    it.each(["/login", "/signup/check-email", "/auth/callback", "/reset-password", "/verify-mfa"])(
        "an incomplete local user on a stale %s URL is sent to onboarding, not kept on a sign-in path",
        async (path) => {
            // These URLs are redirected to "/" by next.config; if one is ever
            // rendered client-side, the gate no longer exempts it.
            s.pathname = path;
            gate();
            await waitFor(() => expect(s.replace).toHaveBeenCalledWith("/onboarding/profile"));
            expect(authNavigations()).toEqual([]);
        },
    );

    it("sends a local user who finished onboarding off an onboarding route to /assistant, never to sign-in", async () => {
        s.pathname = "/onboarding/models";
        s.profile = { ...LOCAL_PROFILE, onboardingComplete: true };
        gate();
        await waitFor(() => expect(s.replace).toHaveBeenCalledWith("/assistant"));
        expect(authNavigations()).toEqual([]);
    });
});
