// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { executeBaselineTask } from "@/lib/hydration/taskExecutors/baselineTask";
import { findTemplatePlaceholders } from "@/lib/hydration/templatePlaceholders";
import { fetchBaselinePolicies, type BaselinePolicy } from "@/lib/templates/loader";
import { baselineFileMatchesPlatform } from "@/components/wizard/targetSelectionModel";
import manifest from "@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const OIB_DIR = path.join(process.cwd(), "public/IntuneTemplates/OpenIntuneBaseline");

const IOS_POLICIES = [
  "IOS/IntuneManagement/CompliancePolicies/iOS - OIB - CP - Device Health - U - Block Jailbroken - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Authentication - D - Enterprise SSO - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - App Store - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - Apple Intelligence - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - Cloud and Storage - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - Lock Screen - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - Password - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Device Security - D - Security Hardening - v1.0.json",
  "IOS/IntuneManagement/SettingsCatalog/iOS - OIB - SC - Updates - D - Update Configuration - v1.0.json",
];

/** Serves the shipped OpenIntuneBaseline files to the loader, as the browser does. */
function serveShippedTemplates() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const relativePath = decodeURIComponent(url.replace(/^\/IntuneTemplates\/OpenIntuneBaseline\//, ""));
      return new Response(readFileSync(path.join(OIB_DIR, relativePath)), { status: 200 });
    })
  );
}

async function loadIosPolicies(): Promise<BaselinePolicy[]> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  serveShippedTemplates();
  const policies = await fetchBaselinePolicies();
  return policies.filter((policy) => policy._oibPlatform === "IOS");
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn<(endpoint: string, body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: "new-id" })),
    delete: vi.fn(),
    patch: vi.fn(),
  };
}

function createContext(
  client: ReturnType<typeof createClient>,
  templates: BaselinePolicy[],
  isPreview: boolean
): ExecutionContext {
  return {
    client: client as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview,
    stopOnFirstError: false,
    cachedBaselineTemplates: templates,
    cachedSettingsCatalogPolicies: [],
    cachedCompliancePolicies: [],
  };
}

function createTask(policy: BaselinePolicy): HydrationTask {
  return {
    id: `baseline-${policy._oibFilePath}`,
    category: "baseline",
    operation: "create",
    itemName: String(policy.displayName),
    templatePath: policy._oibFilePath,
    status: "pending",
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OpenIntuneBaseline iOS v1.0 templates", () => {
  it("lists all 9 iOS policies under the IOS platform", () => {
    const iosFiles = manifest.files.filter((file) => file.path.startsWith("IOS/"));
    expect(iosFiles.map((file) => file.path)).toEqual(IOS_POLICIES);
    expect(manifest.platforms.find((platform) => platform.id === "IOS")).toEqual({
      id: "IOS",
      name: "iOS/iPadOS",
      count: 9,
    });
  });

  it("shows the iOS policies only under the iOS/iPadOS platform filter", () => {
    const iosFiles = manifest.files
      .filter((file) => file.path.startsWith("IOS/"))
      .map((file) => ({ ...file, platform: "IOS", policyType: file.path.split("/")[2] }));

    for (const file of iosFiles) {
      expect(baselineFileMatchesPlatform(file, "ios")).toBe(true);
      expect(baselineFileMatchesPlatform(file, "macos")).toBe(false);
      expect(baselineFileMatchesPlatform(file, "windows")).toBe(false);
      expect(baselineFileMatchesPlatform(file, "android")).toBe(false);
    }
  });

  it("loads each policy with the kit prefix, the marker, and its policy type", async () => {
    const policies = await loadIosPolicies();

    expect(policies.map((policy) => policy._oibFilePath)).toEqual(IOS_POLICIES);
    for (const policy of policies) {
      expect(policy.displayName).toMatch(/^\[IHD\] iOS - OIB - /);
      expect(policy.description).toContain("Imported by Intune Hydration Kit");
      expect(findTemplatePlaceholders(policy)).toEqual([]);
    }

    const compliance = policies.filter((policy) => policy._oibPolicyType === "CompliancePolicies");
    expect(compliance.map((policy) => policy["@odata.type"])).toEqual(["#microsoft.graph.iosCompliancePolicy"]);
    const settingsCatalog = policies.filter((policy) => policy._oibPolicyType === "SettingsCatalog");
    expect(settingsCatalog).toHaveLength(8);
    for (const policy of settingsCatalog) {
      expect(policy["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
      expect(policy.platforms).toBe("iOS");
    }
  });

  it("writes nothing to the tenant in preview mode", async () => {
    const policies = await loadIosPolicies();
    const client = createClient();
    const context = createContext(client, policies, true);

    for (const policy of policies) {
      const result = await executeBaselineTask(createTask(policy), context);
      expect(result).toMatchObject({ success: true, skipped: false });
    }

    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("creates the compliance policy and the Settings Catalog policies on their endpoints", async () => {
    const policies = await loadIosPolicies();
    const client = createClient();
    const context = createContext(client, policies, false);

    for (const policy of policies) {
      const result = await executeBaselineTask(createTask(policy), context);
      expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    }

    const endpoints = client.post.mock.calls.map(([endpoint]) => endpoint);
    expect(endpoints.filter((endpoint) => endpoint === "/deviceManagement/deviceCompliancePolicies")).toHaveLength(1);
    expect(endpoints.filter((endpoint) => endpoint === "/deviceManagement/configurationPolicies")).toHaveLength(8);
    for (const [, body] of client.post.mock.calls) {
      expect(Object.keys(body).some((key) => key.startsWith("_oib"))).toBe(false);
      expect(String(body.description)).toContain("Imported by Intune Hydration Kit");
    }
  });

  it("skips a policy that already exists in the tenant", async () => {
    const policies = await loadIosPolicies();
    const client = createClient();
    const context = createContext(client, policies, false);
    const sso = policies.find((policy) => policy.displayName?.includes("Enterprise SSO"));
    if (!sso) throw new Error("No Enterprise SSO policy");
    context.cachedSettingsCatalogPolicies = [
      { id: "existing-id", name: String(sso.displayName), description: String(sso.description) },
    ];

    const result = await executeBaselineTask(createTask(sso), context);

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp" });
    expect(client.post).not.toHaveBeenCalled();
  });
});
