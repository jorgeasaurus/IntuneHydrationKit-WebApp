import { afterEach, describe, expect, it, vi } from "vitest";
import { createGraphClient, type GraphClient } from "@/lib/graph/client";
import { createAppProtectionPolicy } from "@/lib/graph/appProtection";
import type { AppProtectionPolicy } from "@/types/graph";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";
import { readJsonFile } from "@/scripts/lib/templateCatalog";

const BYOD_DIR = "public/IntuneTemplates/OpenIntuneBaseline/BYOD/IntuneManagement/AppProtection";
const ANDROID_BYOD_NAME = "Android - OIB - App Protection - U - BYOD L2+ - v2.0";
const IOS_BYOD_NAME = "iOS - OIB - App Protection - U - BYOD L2+ - v2.0";
const androidByodTemplate = readJsonFile(`${BYOD_DIR}/${ANDROID_BYOD_NAME}.json`);
const androidTemplate = readJsonFile("public/IntuneTemplates/AppProtection/Android-App-Protection.json");
const iosByodTemplate = readJsonFile(`${BYOD_DIR}/${IOS_BYOD_NAME}.json`);

describe("appProtection create normalization", () => {
  it("removes export-only Android BYOD fields before create", async () => {
    const post = vi.fn().mockResolvedValue({ id: "android-policy-id" });
    const client = { post } as unknown as GraphClient;

    await createAppProtectionPolicy(
      client,
      androidByodTemplate as AppProtectionPolicy
    );
    const normalized = post.mock.calls[0][1] as AppProtectionPolicy;

    expect(normalized.displayName).toBe(ANDROID_BYOD_NAME);
    expect(normalized.description).toMatch(new RegExp(`^OIBID:[0-9A-F-]{36} - ${HYDRATION_MARKER}$`));
    expect(normalized.roleScopeTagIds).toEqual(["0"]);
    expect(normalized.appGroupType).toBe("allMicrosoftApps");
    expect(normalized.requiredAndroidSafetyNetEvaluationType).toBe("hardwareBacked");

    expect(normalized).not.toHaveProperty("@odata.context");
    expect(normalized).not.toHaveProperty("id");
    expect(normalized).not.toHaveProperty("version");
    expect(normalized).not.toHaveProperty("isAssigned");
    expect(normalized).not.toHaveProperty("deployedAppCount");
    expect(normalized).not.toHaveProperty("apps");
    expect(normalized).not.toHaveProperty("assignments");
    expect(normalized).not.toHaveProperty("targetedAppManagementLevels");
    expect(normalized).not.toHaveProperty("minimumRequiredPatchVersion");
    expect(normalized).not.toHaveProperty("minimumWarningPatchVersion");
    expect(normalized).not.toHaveProperty("minimumWipePatchVersion");
    expect(normalized).not.toHaveProperty("customBrowserPackageId");
    expect(normalized).not.toHaveProperty("customDialerAppPackageId");
    expect(normalized).not.toHaveProperty("approvedKeyboards");
    expect(normalized).not.toHaveProperty("exemptedAppPackages");
  });

  it("removes export-only iOS BYOD fields before create", async () => {
    const post = vi.fn().mockResolvedValue({ id: "ios-policy-id" });
    const client = { post } as unknown as GraphClient;

    await createAppProtectionPolicy(
      client,
      iosByodTemplate as AppProtectionPolicy
    );
    const normalized = post.mock.calls[0][1] as AppProtectionPolicy;

    expect(normalized.displayName).toBe(IOS_BYOD_NAME);
    expect(normalized.description).toMatch(new RegExp(`^OIBID:[0-9A-F-]{36} - ${HYDRATION_MARKER}$`));
    expect(normalized.roleScopeTagIds).toEqual(["0"]);
    expect(normalized.appGroupType).toBe("allMicrosoftApps");
    expect(normalized.managedUniversalLinks).toBeDefined();
    expect(normalized.exemptedUniversalLinks).toBeDefined();

    expect(normalized).not.toHaveProperty("@odata.context");
    expect(normalized).not.toHaveProperty("id");
    expect(normalized).not.toHaveProperty("version");
    expect(normalized).not.toHaveProperty("isAssigned");
    expect(normalized).not.toHaveProperty("deployedAppCount");
    expect(normalized).not.toHaveProperty("apps");
    expect(normalized).not.toHaveProperty("assignments");
    expect(normalized).not.toHaveProperty("targetedAppManagementLevels");
    expect(normalized).not.toHaveProperty("customBrowserProtocol");
    expect(normalized).not.toHaveProperty("customDialerAppProtocol");
  });

  it("posts the normalized Android payload", async () => {
    const post = vi.fn().mockResolvedValue({ id: "android-policy-id" });
    const client = { post } as unknown as GraphClient;

    await createAppProtectionPolicy(
      client,
      androidByodTemplate as AppProtectionPolicy
    );

    expect(post).toHaveBeenCalledWith(
      "/deviceAppManagement/androidManagedAppProtections",
      expect.not.objectContaining({
        apps: expect.anything(),
        isAssigned: expect.anything(),
        minimumRequiredPatchVersion: expect.anything(),
      })
    );
  });

  it.each([
    ["Android BYOD L2+ v2.0", androidByodTemplate],
    ["Android-App-Protection.json", androidTemplate],
  ])("posts fingerprintAndBiometricEnabled for %s", async (_name, template) => {
    const post = vi.fn().mockResolvedValue({ id: "android-policy-id" });
    const client = { post } as unknown as GraphClient;

    expect(template).toHaveProperty("fingerprintAndBiometricEnabled", true);
    await createAppProtectionPolicy(client, template as AppProtectionPolicy);

    expect(post).toHaveBeenCalledWith(
      "/deviceAppManagement/androidManagedAppProtections",
      expect.objectContaining({ fingerprintAndBiometricEnabled: true })
    );
  });

  it("does not post fingerprintAndBiometricEnabled for iOS", async () => {
    const post = vi.fn().mockResolvedValue({ id: "ios-policy-id" });
    const client = { post } as unknown as GraphClient;

    await createAppProtectionPolicy(client, {
      ...(iosByodTemplate as AppProtectionPolicy),
      fingerprintAndBiometricEnabled: true,
    } as AppProtectionPolicy);

    expect(post.mock.calls[0][1]).not.toHaveProperty("fingerprintAndBiometricEnabled");
  });

  it("posts the normalized iOS payload", async () => {
    const post = vi.fn().mockResolvedValue({ id: "ios-policy-id" });
    const client = { post } as unknown as GraphClient;

    await createAppProtectionPolicy(client, iosByodTemplate as AppProtectionPolicy);

    expect(post).toHaveBeenCalledWith(
      "/deviceAppManagement/iosManagedAppProtections",
      expect.not.objectContaining({
        apps: expect.anything(),
        isAssigned: expect.anything(),
        customBrowserProtocol: expect.anything(),
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("recovers Android create via GraphClient.postCreate when POST errors after the policy is created", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ error: { code: "ServiceUnavailable", message: "Service unavailable" } }), {
          status: 503,
        });
      }
      if (url.includes("/androidManagedAppProtections")) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: "recovered-android-id",
                displayName: ANDROID_BYOD_NAME,
                description: `OIBID:00000000-0000-0000-0000-000000000000 - ${HYDRATION_MARKER}`,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createGraphClient({ getToken: async () => "app-only-token" });
    const createdPromise = createAppProtectionPolicy(
      client,
      androidByodTemplate as AppProtectionPolicy
    );
    await vi.runAllTimersAsync();
    const created = await createdPromise;

    expect(created.id).toBe("recovered-android-id");
    expect(created["@odata.type"]).toBe("#microsoft.graph.androidManagedAppProtection");
    // Only queries the target Android endpoint (never the unrelated iOS endpoint).
    const getUrls = fetchMock.mock.calls
      .filter(([, init]) => (init?.method ?? "GET") === "GET")
      .map(([url]) => String(url));
    expect(getUrls).toHaveLength(1);
    expect(getUrls[0]).toContain("/androidManagedAppProtections");
  });
});
