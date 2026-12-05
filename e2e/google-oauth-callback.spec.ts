import { test, expect } from "./fixtures";

// Real Next gateway, Express auth and local database, with deliberately invalid
// state/code. No Google consent, token exchange or account access is performed.
for (const provider of ["google-drive", "gmail", "google-calendar"]) {
  test(`${provider} callback relays to the web session and rejects invalid state`, async ({
    page,
    playwright,
    baseURL,
  }) => {
    const callback = `/api/user/integrations/${provider}/oauth/callback?state=invalid-state&code=invalid-code`;
    const response = await page.goto(callback);
    // The local user reaches state validation, not an auth failure.
    expect(response?.status()).toBe(400);
    await expect(page).toHaveURL(
      new RegExp(`/api/user/integrations/${provider}/oauth/finish\\?`),
    );
    await expect(
      page.getByRole("heading", { name: "Authorization failed" }),
    ).toBeVisible();
    expect(await page.locator("body").innerText()).not.toContain(
      "invalid-code",
    );
    // Single-user local mode: a request without cookies is still the local
    // user, so there is no anonymous 401 any more. It must reach the same
    // state validation and keep the no-store/no-referrer headers.
    const cookieless = await playwright.request.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const rejected = await cookieless.get(callback);
      expect(rejected.status()).toBe(400);
      expect(rejected.headers()["cache-control"]).toBe("no-store");
      expect(rejected.headers()["referrer-policy"]).toBe("no-referrer");
    } finally {
      await cookieless.dispose();
    }
  });
}
