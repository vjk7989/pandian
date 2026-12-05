import { expect, type Page } from "@playwright/test";

/**
 * Finish onboarding for the local user if it still needs it.
 *
 * In single-user local mode "/" redirects to /assistant on the server, and only
 * then does the client-side OnboardingGate (once the profile has loaded) send an
 * un-onboarded user on to /onboarding/profile. The URL is therefore /assistant
 * either way for a moment, so it cannot tell the two states apart: wait for
 * what only each state renders instead, the profile step's Organisation field
 * or the assistant composer (the gate shows a loader, not the composer, while
 * onboarding is outstanding).
 *
 * Callers must start on an app route (not /onboarding/*), so the gate restarts
 * an interrupted onboarding from its first step. Idempotent: an onboarded user
 * returns as soon as the composer renders.
 */
export async function completeOnboardingIfRequired(page: Page): Promise<void> {
    const profileStep = page.locator("#organisation");
    const assistantInput = page.getByPlaceholder("How can I help?");
    await expect(profileStep.or(assistantInput)).toBeVisible({
        timeout: 30_000,
    });
    if (await profileStep.isVisible()) {
        await expect(page).toHaveURL(/\/onboarding\/profile/);
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.waitForURL(/\/onboarding\/practice/, {
            timeout: 15_000,
        });
        await page.getByRole("button", { name: "Skip", exact: true }).click();
        await page.waitForURL(/\/onboarding\/invitations/, {
            timeout: 15_000,
        });
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.waitForURL(/\/onboarding\/models/, {
            timeout: 15_000,
        });
        await page.getByRole("button", { name: "Finish", exact: true }).click();
        await expect(assistantInput).toBeVisible({ timeout: 30_000 });
    }
    await expect(page).toHaveURL(/\/assistant/);
}
