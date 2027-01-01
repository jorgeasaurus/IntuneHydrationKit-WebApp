import { expect, test, type BrowserContext } from "@playwright/test";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const USER_ID = "00000000-0000-0000-0000-00000000000b";

/**
 * Simulates Microsoft sign-in: the sign-in window returns at once with a code, and the token
 * request returns an unsigned ID token. A sign-out window stays open. Graph answers 403.
 */
async function simulateMicrosoftSignIn(context: BrowserContext): Promise<void> {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let nonce = "";
  let clientId = "";

  await context.route("https://graph.microsoft.com/**", (route) =>
    route.fulfill({ status: 403, json: { error: { code: "Forbidden", message: "Test" } } })
  );
  await context.route("https://login.microsoftonline.com/**", async (route) => {
    const url = new URL(route.request().url());
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };

    if (url.pathname.endsWith("/oauth2/v2.0/authorize")) {
      nonce = url.searchParams.get("nonce") ?? "";
      clientId = url.searchParams.get("client_id") ?? "";
      const answer = new URLSearchParams({
        code: "test-code",
        state: url.searchParams.get("state") ?? "",
        client_info: encode({ uid: USER_ID, utid: TENANT_ID }),
      });
      const target = `${url.searchParams.get("redirect_uri")}#${answer}`;
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${JSON.stringify(target)})</script>`,
      });
      return;
    }
    if (url.pathname.endsWith("/oauth2/v2.0/token")) {
      const now = Math.floor(Date.now() / 1000);
      const idToken = [
        encode({ alg: "none", typ: "JWT" }),
        encode({
          aud: clientId,
          iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
          iat: now,
          nbf: now,
          exp: now + 3600,
          name: "Test Admin",
          nonce,
          oid: USER_ID,
          preferred_username: "admin@example.com",
          sub: "test-subject",
          tid: TENANT_ID,
          ver: "2.0",
        }),
        "test",
      ].join(".");
      await route.fulfill({
        headers,
        json: {
          token_type: "Bearer",
          scope: "openid profile",
          expires_in: 3600,
          access_token: "test-access-token",
          id_token: idToken,
          client_info: encode({ uid: USER_ID, utid: TENANT_ID }),
        },
      });
      return;
    }
    await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Test</title>" });
  });
}

test.describe("Sign-in", () => {
  test("opens the Microsoft sign-in window when window.open is not a function", async ({ context, page }) => {
    await context.route("https://login.microsoftonline.com/**", async (route) => {
      await route.fulfill({
        body: "<!doctype html><title>Microsoft sign-in test target</title>",
        contentType: "text/html",
        status: 200,
      });
    });
    await page.goto("/");
    await page.evaluate(() => {
      Object.defineProperty(window, "open", {
        configurable: true,
        writable: true,
        value: document.createElement("div"),
      });
    });

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    const popup = await popupPromise;

    await popup.waitForURL(/login\.microsoftonline\.com/, { timeout: 30_000 });
    expect(new URL(popup.url()).searchParams.get("redirect_uri")).toBe(
      `${new URL(page.url()).origin}/auth/redirect`
    );
  });

  test("opens the Microsoft sign-in window through iframe recovery when window.open is broken before startup", async ({ context, page }) => {
    await context.route("https://login.microsoftonline.com/**", async (route) => {
      await route.fulfill({
        body: "<!doctype html><title>Microsoft sign-in test target</title>",
        contentType: "text/html",
        status: 200,
      });
    });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      Object.defineProperty(window, "open", {
        configurable: true,
        writable: true,
        value: document.createElement("div"),
      });
    });
    await page.goto("/");
    expect(
      await page.evaluate(() => document.querySelectorAll('iframe[aria-hidden="true"][tabindex="-1"]').length)
    ).toBe(0);

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    const popup = await popupPromise;

    await popup.waitForURL(/login\.microsoftonline\.com/, { timeout: 30_000 });
    expect(new URL(popup.url()).searchParams.get("redirect_uri")).toBe(
      `${new URL(page.url()).origin}/auth/redirect`
    );
  });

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

  test("goes to the home page at once after a closed sign-in window", async ({ context, page }) => {
    await context.route("https://login.microsoftonline.com/**", (route) =>
      route.fulfill({ body: "<!doctype html><title>Test</title>", contentType: "text/html" })
    );
    await page.goto("/");

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    const popup = await popupPromise;
    await popup.waitForURL(/login\.microsoftonline\.com/, { timeout: 30_000 });
    await popup.close();

    // Client navigation keeps the pending MSAL sign-in, as a click on a link does.
    await page.locator('a[href="/templates"]:visible').first().click();
    await page.waitForURL("**/templates");
    await page.getByRole("link", { name: "Open the wizard" }).click();

    await expect(page.getByText("Sign in to continue to the wizard")).toBeVisible();
  });

  test("shows the sign-out and returns home when the sign-out window is closed", async ({ context, page }) => {
    await simulateMicrosoftSignIn(context);
    await page.clock.install();
    await page.goto("/");
    await page.getByRole("button", { name: /sign in with microsoft/i }).click();
    await page.waitForURL("**/wizard");

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Sign Out" }).click();
    await (await popupPromise).close();
    await expect(page.getByText("Signing out…")).toBeVisible();

    await page.clock.fastForward(61_000);
    await expect(page.getByRole("button", { name: /sign in with microsoft/i }).first()).toBeVisible();
    await expect(page.getByText("Sign in to continue to the wizard")).toHaveCount(0);
  });
});
