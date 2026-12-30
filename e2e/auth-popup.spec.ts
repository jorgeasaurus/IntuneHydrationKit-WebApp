import { expect, test } from "@playwright/test";

test.describe("Sign-in", () => {
  test("opens the Microsoft sign-in window directly from the call to action", async ({ context, page }) => {
    await context.route("https://login.microsoftonline.com/**", async (route) => {
      await route.fulfill({
        body: "<!doctype html><title>Microsoft sign-in test target</title>",
        contentType: "text/html",
        status: 200,
      });
    });
    await page.goto("/");

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    const popup = await popupPromise;

    await popup.waitForURL(/login\.microsoftonline\.com/, { timeout: 30_000 });
    // MSAL 5 completes every flow on the blank redirect page (MSAL_REDIRECT_BRIDGE_PATH).
    expect(new URL(popup.url()).searchParams.get("redirect_uri")).toBe(
      `${new URL(page.url()).origin}/auth/redirect`
    );
  });

  test("waits 5 minutes for the user in the Microsoft sign-in window", async ({ context, page }) => {
    await context.route("https://login.microsoftonline.com/**", async (route) => {
      await route.fulfill({
        body: "<!doctype html><title>Microsoft sign-in test target</title>",
        contentType: "text/html",
        status: 200,
      });
    });
    const signInErrors: string[] = [];
    page.on("console", (message) => {
      if (message.text().startsWith("Sign in error:")) signInErrors.push(message.text());
    });
    await page.clock.install();
    await page.goto("/");

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    const popup = await popupPromise;
    await popup.waitForURL(/login\.microsoftonline\.com/, { timeout: 30_000 });

    await page.clock.fastForward(4 * 60_000);
    // Give an error from an earlier timeout time to reach the console.
    await page.waitForTimeout(500);
    expect(signInErrors).toEqual([]);

    await page.clock.fastForward(61_000);
    await expect.poll(() => signInErrors.join()).toContain("timed_out");
  });
});
