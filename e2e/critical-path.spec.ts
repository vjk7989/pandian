/**
 * Critical path E2E tests:
 *   1. Authenticated landing — /assistant loads correctly
 *   2. Projects — create a project, upload a PDF, open the project assistant,
 *      read its text through the model tool path and reload the saved answer
 *
 * Auth: none. Single-user local mode has no sign-in (see e2e/auth.setup.ts).
 */
import { test, expect } from "./fixtures";
import { hasLlmKey, LLM_SKIP_REASON } from "./llm";
import { createProject, PDF_FIXTURE, selectClaudeModel, expectSavedAnswer } from "./helpers";

/* ─── Test 1: authenticated landing ─────────────────────────────────────── */

test("authenticated user lands on the assistant page", async ({ page }) => {
    await page.goto("/assistant");
    await expect(page).toHaveURL(/\/assistant/);
    /* The InitialView renders a greeting heading */
    await expect(page.locator("h1, h2").first()).toBeVisible({ timeout: 10_000 });
});

/* ─── Test 2: create project → upload PDF → chat ─────────────────────────── */

test("project document: read uploaded PDF and reload the saved answer", async ({ page }) => {
    test.skip(!hasLlmKey, LLM_SKIP_REASON);
    test.setTimeout(120_000);
    await createProject(page, `E2E document ${Date.now()}`, PDF_FIXTURE);
    await page.goto(`${page.url().split("?")[0]}/assistant`);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    // Opening the composer must not persist an empty chat; first send creates it.
    // This dynamic composer route is compiled on first use in the development
    // stress job; navigation must settle before we interact with its controls.
    await expect(page).toHaveURL(/\/projects\/[^/]+\/assistant\/chat$/, { timeout: 30_000 });
    await selectClaudeModel(page);
    const input = page.getByPlaceholder("How can I help?");
    await input.fill("Read test.pdf and quote its first line.");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/projects\/[^/]+\/assistant\/chat\/[^/]+$/);
    // This text exists only in the PDF, never in the question. The fixture must
    // request read_document and receive the real extracted text before answering.
    await expectSavedAnswer(page, "Test PDF Document");
});

/* ─── Test 3: the removed login page sends visitors to the app ───────────── */

test("the removed /login page lands on the assistant", async ({ page }) => {
    await page.goto("/login");
    await expect(page).toHaveURL(/\/assistant/, { timeout: 15_000 });
});
