import { test as setup, expect } from "@playwright/test";
import { completeOnboardingIfRequired } from "./onboarding";

/**
 * Single-user local mode: there is no sign-in. The backend resolves every
 * request to the one local user, so the only bootstrap a run needs is for that
 * user to finish onboarding once. Its profile is stored server-side, so every
 * later page and context, with or without cookies, lands on the app directly.
 *
 * Idempotent, so a retry or a rerun against a database that already holds the
 * onboarded local user passes straight through.
 */
setup("finish onboarding for the local user", async ({ page }) => {
    setup.setTimeout(120_000);
    await page.goto("/");
    await completeOnboardingIfRequired(page);

    // The completion must be stored server-side, not only in this page's
    // state: every later spec opens a fresh context and must not be sent back
    // into onboarding.
    const profile = await page.evaluate(async () => {
        const response = await fetch("/api/user/profile", {
            credentials: "include",
        });
        return {
            status: response.status,
            onboardingComplete: response.ok
                ? ((await response.json()) as { onboardingComplete?: boolean })
                      .onboardingComplete
                : undefined,
        };
    });
    expect(profile.status).toBe(200);
    expect(profile.onboardingComplete).not.toBe(false);
});
