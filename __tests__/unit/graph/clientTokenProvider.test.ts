// @vitest-environment node
/**
 * The client runs outside the browser (the smoke runner imports it in Node). No module is
 * mocked here: msalConfig creates its PublicClientApplication at import, without `window`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthSessionExpiredError } from "@/lib/auth/authUtils";
import { GraphClient, createGraphClient } from "@/lib/graph/client";

function stubGraph() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ value: [{ id: "org-id" }] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("GraphClient token provider", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("imports in Node, where there is no window", () => {
    expect(typeof window).toBe("undefined");
    expect(createGraphClient()).toBeInstanceOf(GraphClient);
  });

  it("sends the provider token without an MSAL account", async () => {
    const fetchMock = stubGraph();
    const getToken = vi.fn().mockResolvedValue("app-only-token");
    const client = createGraphClient({ getToken });

    await expect(client.getCollection("/organization?$select=id", "v1.0")).resolves.toEqual([{ id: "org-id" }]);

    expect(getToken).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://graph.microsoft.com/v1.0/organization?$select=id");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer app-only-token");
  });

  it("gives the provider token to callers that need the raw token", async () => {
    const client = createGraphClient({ getToken: async () => "app-only-token" });

    await expect(client.getAccessToken()).resolves.toBe("app-only-token");
  });

  it("sends no request when the provider fails, after the usual retries", async () => {
    vi.useFakeTimers();
    const fetchMock = stubGraph();
    const getToken = vi.fn(() => Promise.reject(new Error("token expired")));
    const client = createGraphClient({ getToken });

    const request = expect(client.get("/organization")).rejects.toThrow("token expired");
    await vi.runAllTimersAsync();
    await request;
    vi.useRealTimers();

    expect(getToken).toHaveBeenCalledTimes(4);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks MSAL without a provider, and MSAL has no account here", async () => {
    const fetchMock = stubGraph();

    await expect(createGraphClient().getAccessToken()).rejects.toBeInstanceOf(AuthSessionExpiredError);
    await expect(
      createGraphClient({ tenantId: "tenant-id", homeAccountId: "home-account-id" }).get("/organization")
    ).rejects.toBeInstanceOf(AuthSessionExpiredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
