// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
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

const APPLE_UPDATES_DIR = path.join(
  process.cwd(),
  "public/IntuneTemplates/AppleUpdates/MACOS/IntuneManagement/SettingsCatalog"
);
const TENANT_ID = "12345678-1234-1234-1234-123456789abc";

const MACOS_POLICIES = [
  "MACOS/IntuneManagement/CompliancePolicies/MacOS - OIB - Compliance - U - Device Health - v1.0.json",
  "MACOS/IntuneManagement/CompliancePolicies/MacOS - OIB - Compliance - U - Device Security - v1.0.json",
  "MACOS/IntuneManagement/CompliancePolicies/MacOS - OIB - Compliance - U - Password - v1.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Authentication - D - Platform SSO - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Defender Antivirus - D - MDE Configuration - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Device Security - D - Firewall - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Device Security - D - Gatekeeper - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Device Security - D - Restrictions - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Device Security - D - Screensaver - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Device Security - Passcode - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Disk Encryption - D - FileVault - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Edge - D - Security - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Edge - U - Extensions - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Edge - U - Profiles, Sign-In and Sync - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Edge - U - Updates - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Edge - U - User Experience - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft Office - D - Office Configuration - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Microsoft OneDrive - U - Known Folder Move - v2.0.json",
  "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Updates - D - Update Configuration - v2.0.json",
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

async function loadMacosPolicies(): Promise<BaselinePolicy[]> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  serveShippedTemplates();
  const policies = await fetchBaselinePolicies();
  return policies.filter((policy) => policy._oibPlatform === "MACOS");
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
    tenantId: TENANT_ID,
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

describe("OpenIntuneBaseline macOS v2.0 beta templates", () => {
  it("lists the 3 compliance and 16 Settings Catalog policies under the MACOS platform", () => {
    const macosFiles = manifest.files.filter((file) => file.path.startsWith("MACOS/"));
    expect(macosFiles.map((file) => file.path)).toEqual(MACOS_POLICIES);
    expect(MACOS_POLICIES.filter((file) => file.includes("/CompliancePolicies/"))).toHaveLength(3);
    expect(MACOS_POLICIES.filter((file) => file.includes("/SettingsCatalog/"))).toHaveLength(16);
    expect(MACOS_POLICIES.some((file) => file.includes("/SettingsCatalog/") && !file.endsWith(" - v2.0.json"))).toBe(false);
    expect(manifest.platforms.find((platform) => platform.id === "MACOS")).toEqual({
      id: "MACOS",
      name: "macOS",
      count: 19,
    });
  });

  it("shows the macOS policies only under the macOS platform filter", () => {
    const macosFiles = manifest.files
      .filter((file) => file.path.startsWith("MACOS/"))
      .map((file) => ({ ...file, platform: "MACOS", policyType: file.path.split("/")[2] }));

    for (const file of macosFiles) {
      expect(baselineFileMatchesPlatform(file, "macos")).toBe(true);
      expect(baselineFileMatchesPlatform(file, "ios")).toBe(false);
      expect(baselineFileMatchesPlatform(file, "windows")).toBe(false);
      expect(baselineFileMatchesPlatform(file, "android")).toBe(false);
    }
  });

  it("loads each policy with the kit prefix, the marker, and its policy type", async () => {
    const policies = await loadMacosPolicies();

    expect(policies.map((policy) => policy._oibFilePath)).toEqual(MACOS_POLICIES);
    for (const policy of policies) {
      expect(policy.displayName).toMatch(/^\[IHD\] MacOS - OIB - /);
      expect(policy.description).toContain("Imported by Intune Hydration Kit");
    }

    const compliance = policies.filter((policy) => policy._oibPolicyType === "CompliancePolicies");
    expect(compliance).toHaveLength(3);
    for (const policy of compliance) {
      expect(policy["@odata.type"]).toBe("#microsoft.graph.macOSCompliancePolicy");
    }
    const settingsCatalog = policies.filter((policy) => policy._oibPolicyType === "SettingsCatalog");
    expect(settingsCatalog).toHaveLength(16);
    for (const policy of settingsCatalog) {
      expect(policy["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
      expect(policy.platforms).toBe("macOS");
    }
  });

  it("keeps the v2.0 update policy name apart from the Apple software update templates", () => {
    const appleUpdateNames = readdirSync(APPLE_UPDATES_DIR).map((file) => file.replace(/\.json$/, ""));
    expect(appleUpdateNames.length).toBeGreaterThan(0);
    const oibNames = manifest.files.filter((file) => file.path.startsWith("MACOS/")).map((file) => file.displayName);
    expect(oibNames.filter((name) => appleUpdateNames.includes(name))).toEqual([]);
  });

  it("writes nothing to the tenant in preview mode", async () => {
    const policies = await loadMacosPolicies();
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

  it("creates the compliance and Settings Catalog policies on their endpoints with the tenant ID filled in", async () => {
    const policies = await loadMacosPolicies();
    const client = createClient();
    const context = createContext(client, policies, false);

    for (const policy of policies) {
      const result = await executeBaselineTask(createTask(policy), context);
      expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    }

    const endpoints = client.post.mock.calls.map(([endpoint]) => endpoint);
    expect(endpoints.filter((endpoint) => endpoint === "/deviceManagement/deviceCompliancePolicies")).toHaveLength(3);
    expect(endpoints.filter((endpoint) => endpoint === "/deviceManagement/configurationPolicies")).toHaveLength(16);
    for (const [, body] of client.post.mock.calls) {
      expect(Object.keys(body).some((key) => key.startsWith("_oib"))).toBe(false);
      expect(String(body.description)).toContain("Imported by Intune Hydration Kit");
      expect(findTemplatePlaceholders(body)).toEqual([]);
    }

    const kfm = client.post.mock.calls.find(([, body]) => String(body.name).includes("Known Folder Move"));
    if (!kfm) throw new Error("No Known Folder Move policy was created");
    expect(JSON.stringify(kfm[1])).toContain(TENANT_ID);
    expect(JSON.stringify(kfm[1])).not.toMatch(/%OrganizationId%/i);
  });

  it("skips a policy that already exists in the tenant", async () => {
    const policies = await loadMacosPolicies();
    const client = createClient();
    const context = createContext(client, policies, false);
    const fileVault = policies.find((policy) => policy.displayName?.includes("FileVault"));
    if (!fileVault) throw new Error("No FileVault policy");
    context.cachedSettingsCatalogPolicies = [
      { id: "existing-id", name: String(fileVault.displayName), description: String(fileVault.description) },
    ];

    const result = await executeBaselineTask(createTask(fileVault), context);

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp" });
    expect(client.post).not.toHaveBeenCalled();
  });
});
