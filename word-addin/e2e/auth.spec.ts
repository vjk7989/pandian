/**
 * Session E2E coverage for the Pandian Word add-in in single-user local mode.
 *
 * There is no sign-in: the backend resolves every request to the local user.
 *   - App.tsx loading spinner -> session check -> floating shell
 *   - a failed session check -> auth/SessionUnavailable.tsx, whose Retry asks again
 *   - auth/useAuth.ts session synchronization without exposing bearer tokens
 *
 * The Pandian backend session endpoint is mocked by the shared fixture.
 */
import { test, expect } from "./support/fixtures";

test.describe("session", () => {
  test("boots straight into the floating shell with the local session", async ({
    addin,
    page,
  }) => {
    addin.seedToken("local-session");
    await addin.gotoTaskpane();
    await addin.expectAuthedShell();

    await expect(page.getByText("Loading…")).toBeHidden();
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  test("has no sign-in or sign-out controls", async ({ addin, page }) => {
    addin.seedToken("local-session");
    await addin.gotoTaskpane();
    await addin.expectAuthedShell();
    await page.getByRole("button", { name: "Open menu" }).click();

    await expect(page.getByRole("menuitem", { name: /sign out|log out/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /log in|sign in|continue with google/i })).toHaveCount(0);
  });

  test("a failed session check shows Retry, and Retry recovers", async ({
    addin,
    page,
  }) => {
    addin.seedToken("local-session");
    let failing = true;
    await page.route("**/auth/session", (route, request) => {
      if (request.method() !== "GET" || !failing) return route.fallback();
      return route.abort("failed");
    });
    await addin.gotoTaskpane();

    await expect(page.getByText("Couldn't reach Pandian")).toBeVisible();
    await expect(page.getByRole("button", { name: "Open menu" })).toHaveCount(0);

    failing = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await addin.expectAuthedShell();
  });

  test("a 401 from the session endpoint shows Retry, not a login page", async ({
    addin,
    page,
  }) => {
    await addin.gotoTaskpane();
    await expect(page.getByText("Couldn't reach Pandian")).toBeVisible();
    await expect(page.getByRole("button", { name: /log in|sign in/i })).toHaveCount(0);
  });

  test("legacy Office token storage is erased during migration", async ({
    addin,
  }) => {
    addin.seedToken("legacy-access-token");
    addin.seedRefreshToken("legacy-refresh-token");
    await addin.gotoTaskpane();
    await addin.expectAuthedShell();
    expect(await addin.getToken()).toBeNull();
    expect(await addin.getRefreshToken()).toBeNull();
  });

  test("authenticated API calls use same-origin cookies without bearer headers", async ({
    addin,
    page,
  }) => {
    addin.seedToken("cookie-session");
    let authorization: string | undefined;
    let requestOrigin = "";
    await page.route("**/workflows**", (route, request) => {
      authorization = request.headers()["authorization"];
      requestOrigin = new URL(request.url()).origin;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "[]",
      });
    });

    await addin.gotoTaskpane();
    await addin.expectAuthedShell();
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("menuitemradio", { name: "Workflows" }).click();
    await expect(page.getByText("No workflows found.")).toBeVisible();
    expect(authorization).toBeUndefined();
    expect(requestOrigin).toBe("http://localhost:3100");
  });

  test("an expired backend session returns the task pane to the retry screen", async ({
    addin,
    page,
  }) => {
    addin.seedToken("expired-cookie-session");
    await page.route("**/workflows**", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Invalid or expired session" }),
      }),
    );

    // Override only after the initial cookie session has mounted.
    await addin.gotoTaskpane();
    await addin.expectAuthedShell();
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Invalid or expired session" }),
      }),
    );
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("menuitemradio", { name: "Workflows" }).click();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});
