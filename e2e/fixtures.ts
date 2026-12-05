import { test as base, expect } from "@playwright/test";
export { expect };
export type { Page } from "@playwright/test";

/* Single-user local mode: there is no account to sign in as. The auth.setup.ts
   project finishes onboarding for the one local user before the browser
   projects run, so every page in every test already lands on the app. */
export const test = base.extend({
    /** Opt-in development stress profile shared by every browser flow. */
    page: async ({ page, browserName }, use) => {
        if (process.env.REACT_STRESS !== "1") {
            await use(page);
            return;
        }
        const diagnostics: string[] = [];
        const record = (message: string) => {
            if (/maximum update depth|too many re-renders|getSnapshot.*cached|ResizeObserver loop/i.test(message)) {
                diagnostics.push(message);
            }
        };
        page.on("console", (message) => record(message.text()));
        page.on("pageerror", (error) => record(error.message));
        if (browserName === "chromium") {
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        }
        await use(page);
        expect(diagnostics, "React/observer feedback-loop diagnostics").toEqual([]);
    },
});
