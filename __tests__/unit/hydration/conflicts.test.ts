import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphClient } from "@/lib/graph/client";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import { CheckCancelledError, detectConflicts, getRequiredConflictCacheKeys } from "@/lib/hydration/conflicts";
import { loadTenantCaches } from "@/lib/hydration/drift/scan";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask, TaskCategory } from "@/types/hydration";

const MARKER = "Imported by Intune Hydration Kit";

const groupTemplate = {
  displayName: "[IHD] Intune - Windows Devices",
  description: `Windows devices ${MARKER}`,
  membershipRule: '(device.deviceOSType -eq "Windows")',
};
const staticTemplate = { displayName: "[IHD] Static", description: MARKER, isStaticGroup: true };
const filterTemplate = { displayName: "[IHD] Windows - Corporate", description: MARKER, platform: "windows10AndLater", rule: '(device.deviceOwnership -eq "Corporate")' };
const caTemplate = {
  displayName: "Block legacy authentication",
  state: "enabled",
  conditions: { clientAppTypes: ["exchangeActiveSync", "other"], users: { includeUsers: ["All"], excludeUsers: [] } },
  grantControls: { operator: "OR", builtInControls: ["block"] },
  sessionControls: null,
};

function task(category: TaskCategory, itemName: string, id = `${category}-${itemName}`): HydrationTask {
  return { id, category, operation: "create", itemName, status: "pending" };
}

function graphGroup(overrides: Record<string, unknown> = {}) {
  return {
    id: "g-1",
    displayName: groupTemplate.displayName,
    description: groupTemplate.description,
    groupTypes: ["DynamicMembership"],
    mailEnabled: false,
    securityEnabled: true,
    membershipRule: groupTemplate.membershipRule,
    membershipRuleProcessingState: "On",
    ...overrides,
  };
}

function createClient(get: (endpoint: string) => Promise<unknown>) {
  return {
    get: vi.fn(get),
    getCollection: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    batch: vi.fn(),
  };
}

function context(client: ReturnType<typeof createClient>, overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: client as unknown as GraphClient,
    operationMode: "create",
    isPreview: true,
    stopOnFirstError: false,
    ...overrides,
  };
}

function expectNoWrites(client: ReturnType<typeof createClient>) {
  expect(client.post).not.toHaveBeenCalled();
  expect(client.patch).not.toHaveBeenCalled();
  expect(client.delete).not.toHaveBeenCalled();
  expect(client.batch).not.toHaveBeenCalled();
}

beforeEach(() => {
  cacheTemplates("groups", [groupTemplate, staticTemplate]);
  cacheTemplates("filters", [filterTemplate]);
  cacheTemplates("conditionalAccess", [caTemplate]);
});

afterEach(() => {
  for (const category of ["groups", "filters", "conditionalAccess"]) clearCategoryCache(category);
});

describe("detectConflicts", () => {
  it("reports existing objects with marker and comparison, using GET requests only", async () => {
    const client = createClient(async (endpoint) => {
      if (endpoint.startsWith("/groups/g-1")) return graphGroup({ membershipRule: '(device.deviceOSType -eq "Linux")' });
      if (endpoint.startsWith("/identity/conditionalAccess/policies/ca-1")) {
        return { ...caTemplate, id: "ca-1", displayName: "Block legacy authentication", state: "disabled", sessionControls: null };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    });
    const ctx = context(client, {
      cachedIntuneGroups: [{ id: "g-1", displayName: "Intune - Windows Devices", description: groupTemplate.description } as never],
      cachedFilters: [],
      cachedConditionalAccessPolicies: [{ id: "ca-1", displayName: "Block legacy authentication", state: "enabled" }],
    });

    const report = await detectConflicts(
      [task("groups", groupTemplate.displayName), task("groups", staticTemplate.displayName), task("filters", filterTemplate.displayName), task("conditionalAccess", caTemplate.displayName)],
      ctx
    );

    expect(report.checked).toBe(4);
    expect(report.unchecked).toEqual([]);
    expect(report.conflicts).toHaveLength(2);
    const [group, policy] = report.conflicts;
    expect(group).toMatchObject({ category: "groups", existingId: "g-1", marker: "present", comparison: { status: "differs" } });
    expect(group.comparison.differences[0].path).toBe("membershipRule");
    // An administrator's policy with the same name: no marker in the display name. State is not compared.
    expect(policy).toMatchObject({ category: "conditionalAccess", existingId: "ca-1", marker: "missing", comparison: { status: "matches" } });
    expectNoWrites(client);
  });

  it("names the categories that could not be checked when a cache did not load, instead of reporting no conflicts", async () => {
    const client = createClient(async () => graphGroup());
    const ctx = context(client, {
      cachedIntuneGroups: [],
      prefetchErrors: { cachedFilters: "[403] Forbidden" },
    });

    const report = await detectConflicts([task("groups", groupTemplate.displayName), task("filters", filterTemplate.displayName)], ctx);

    expect(report.conflicts).toEqual([]);
    expect(report.checked).toBe(1);
    expect(report.unchecked).toEqual([
      {
        category: "filters",
        itemName: filterTemplate.displayName,
        reason: "Could not read the existing device filters from the tenant ([403] Forbidden).",
      },
    ]);
    expectNoWrites(client);
  });

  it("reports an existing Apple software update policy and compares its settings, using GET requests only", async () => {
    const name = "[IHD] macOS - Software Update - DDM Enforce Latest Version";
    const settings = [
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
        settingInstance: {
          "@odata.type": "#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance",
          settingDefinitionId: "ddm-latestsoftwareupdate_installtime",
          simpleSettingValue: { "@odata.type": "#microsoft.graph.deviceManagementConfigurationStringSettingValue", value: "02:00" },
        },
      },
    ];
    cacheTemplates("appleUpdates", [
      { name, displayName: name, description: MARKER, platforms: "macOS", technologies: "mdm,appleRemoteManagement", settings },
    ]);
    const client = createClient(async (endpoint) => {
      if (endpoint === "/deviceManagement/configurationPolicies/sc-1") {
        return { id: "sc-1", name, description: MARKER, platforms: "macOS", technologies: "mdm,appleRemoteManagement" };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    });
    client.getCollection.mockResolvedValue(settings);

    try {
      const report = await detectConflicts(
        [task("appleUpdates", name), task("appleUpdates", "[IHD] iOS - Software Update - DDM Enforce Latest Version")],
        context(client, { cachedSettingsCatalogPolicies: [{ id: "sc-1", name, description: MARKER }] })
      );

      expect(report.conflicts).toHaveLength(1);
      expect(report.conflicts[0]).toMatchObject({ category: "appleUpdates", existingId: "sc-1", marker: "present" });
      // The iOS template is not cached here, so it is reported as not checked rather than missing.
      expect(report.unchecked).toEqual([
        { category: "appleUpdates", itemName: "[IHD] iOS - Software Update - DDM Enforce Latest Version", reason: "Template not found." },
      ]);
      expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/configurationPolicies/sc-1/settings");
      expectNoWrites(client);
    } finally {
      clearCategoryCache("appleUpdates");
    }
  });

  it("reports an existing Windows maintenance window policy and compares its settings, using GET requests only", async () => {
    const name = "[IHD] Win - Maintenance Window - Weekly Sunday Overnight";
    const settings = [
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
        settingInstance: {
          "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance",
          settingDefinitionId: "device_vendor_msft_maintenancewindows_workloadtype",
          choiceSettingCollectionValue: [
            {
              "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingValue",
              value: "device_vendor_msft_maintenancewindows_workloadtype_1",
              children: [],
            },
          ],
        },
      },
    ];
    cacheTemplates("maintenanceWindows", [
      {
        name,
        displayName: name,
        description: MARKER,
        platforms: "windows10",
        technologies: "mdm",
        templateReference: { templateId: "376dba80-ed56-46a7-9975-a655e95ff24c_1" },
        settings,
      },
    ]);
    const client = createClient(async (endpoint) => {
      if (endpoint === "/deviceManagement/configurationPolicies/mw-1") {
        return {
          id: "mw-1",
          name,
          description: MARKER,
          platforms: "windows10",
          technologies: "mdm",
          templateReference: { templateId: "376dba80-ed56-46a7-9975-a655e95ff24c_1" },
        };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    });
    client.getCollection.mockResolvedValue(settings);

    try {
      const report = await detectConflicts(
        [
          task("maintenanceWindows", name),
          task("maintenanceWindows", "[IHD] Win - Maintenance Window - Monthly Fourth Saturday"),
        ],
        context(client, { cachedSettingsCatalogPolicies: [{ id: "mw-1", name, description: MARKER }] })
      );

      expect(report.conflicts).toHaveLength(1);
      expect(report.conflicts[0]).toMatchObject({
        category: "maintenanceWindows",
        existingId: "mw-1",
        marker: "present",
        comparison: { status: "matches" },
      });
      expect(report.unchecked).toEqual([
        {
          category: "maintenanceWindows",
          itemName: "[IHD] Win - Maintenance Window - Monthly Fourth Saturday",
          reason: "Template not found.",
        },
      ]);
      expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/configurationPolicies/mw-1/settings");
      expectNoWrites(client);
    } finally {
      clearCategoryCache("maintenanceWindows");
    }
  });

  it("reports an existing Microsoft security baseline and compares its settings, using GET requests only", async () => {
    const name = "[IHD] Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512";
    const settings = [
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
        settingInstance: {
          "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance",
          settingDefinitionId: "user_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettings_l_blockmacroexecutionfrominternet",
          choiceSettingValue: {
            "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingValue",
            value: "user_vendor_msft_policy_config_office16v2~policy~l_microsoftofficemachine~l_securitysettings_l_blockmacroexecutionfrominternet_1",
            children: [],
          },
        },
      },
    ];
    cacheTemplates("securityBaselines", [
      {
        name,
        displayName: name,
        description: MARKER,
        platforms: "windows10",
        technologies: "mdm",
        templateReference: { templateId: "90316f12-246d-44c6-a767-f87692e86083_3" },
        settings,
      },
    ]);
    const client = createClient(async (endpoint) => {
      if (endpoint === "/deviceManagement/configurationPolicies/sb-1") {
        return {
          id: "sb-1",
          name,
          description: MARKER,
          platforms: "windows10",
          technologies: "mdm",
          templateReference: { templateId: "90316f12-246d-44c6-a767-f87692e86083_3" },
        };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    });
    client.getCollection.mockResolvedValue(settings);

    try {
      const report = await detectConflicts(
        [
          task("securityBaselines", name),
          task("securityBaselines", "[IHD] Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1"),
        ],
        context(client, { cachedSettingsCatalogPolicies: [{ id: "sb-1", name, description: MARKER }] })
      );

      expect(report.conflicts).toHaveLength(1);
      expect(report.conflicts[0]).toMatchObject({
        category: "securityBaselines",
        existingId: "sb-1",
        marker: "present",
        comparison: { status: "matches" },
      });
      expect(report.unchecked).toEqual([
        {
          category: "securityBaselines",
          itemName: "[IHD] Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1",
          reason: "Template not found.",
        },
      ]);
      expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/configurationPolicies/sb-1/settings");
      expectNoWrites(client);
    } finally {
      clearCategoryCache("securityBaselines");
    }
  });

  it("reports an existing Endpoint Privilege Management policy and compares its settings, using GET requests only", async () => {
    const name = "[IHD] Win - EPM - Elevation Settings - Deny Unmanaged Elevations";
    const settings = [
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
        settingInstance: {
          "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance",
          settingDefinitionId: "device_vendor_msft_policy_elevationclientsettings_enableepm",
          choiceSettingValue: {
            "@odata.type": "#microsoft.graph.deviceManagementConfigurationChoiceSettingValue",
            value: "device_vendor_msft_policy_elevationclientsettings_enableepm_1",
            children: [],
          },
        },
      },
    ];
    cacheTemplates("endpointPrivilegeManagement", [
      {
        name,
        displayName: name,
        description: MARKER,
        platforms: "windows10",
        technologies: "mdm,endpointPrivilegeManagement",
        templateReference: { templateId: "e7dcaba4-959b-46ed-88f0-16ba39b14fd8_1" },
        settings,
      },
    ]);
    const client = createClient(async (endpoint) => {
      if (endpoint === "/deviceManagement/configurationPolicies/epm-1") {
        return {
          id: "epm-1",
          name,
          description: MARKER,
          platforms: "windows10",
          technologies: "mdm,endpointPrivilegeManagement",
          templateReference: { templateId: "e7dcaba4-959b-46ed-88f0-16ba39b14fd8_1" },
        };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    });
    client.getCollection.mockResolvedValue(settings);

    try {
      const report = await detectConflicts(
        [
          task("endpointPrivilegeManagement", name),
          task("endpointPrivilegeManagement", "[IHD] Win - EPM - Elevation Rules - User Confirmed Elevation"),
        ],
        context(client, { cachedSettingsCatalogPolicies: [{ id: "epm-1", name, description: MARKER }] })
      );

      expect(report.conflicts).toHaveLength(1);
      expect(report.conflicts[0]).toMatchObject({
        category: "endpointPrivilegeManagement",
        existingId: "epm-1",
        marker: "present",
        comparison: { status: "matches" },
      });
      expect(report.unchecked).toEqual([
        {
          category: "endpointPrivilegeManagement",
          itemName: "[IHD] Win - EPM - Elevation Rules - User Confirmed Elevation",
          reason: "Template not found.",
        },
      ]);
      expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/configurationPolicies/epm-1/settings");
      expectNoWrites(client);
    } finally {
      clearCategoryCache("endpointPrivilegeManagement");
    }
  });

  it("reports categories that are not checked before the run", async () => {
    const client = createClient(async () => ({}));
    const report = await detectConflicts(
      [
        task("enrollment", "Autopilot"),
        task("win32Apps", "7-Zip"),
        task("remediations", "Remediation"),
        task("windowsUpdates", "Feature Update"),
        task("cloudPki", "Root CA"),
      ],
      context(client)
    );
    expect(report.unchecked.map((item) => item.category)).toEqual([
      "enrollment",
      "win32Apps",
      "remediations",
      "windowsUpdates",
      "cloudPki",
    ]);
    expect(report.unchecked.every((item) => !item.reason.includes("This category is not checked here."))).toBe(true);
    expect(client.get).not.toHaveBeenCalled();
  });

  it("resolves V2Compliance, GroupPolicyConfiguration, and SecurityIntent baseline policies in conflict checks", async () => {
    const v2Name = "[IHD] Baseline V2 Compliance";
    const gpoName = "[IHD] Baseline ADMX Policy";
    const intentName = "[IHD] Baseline Security Intent";
    cacheTemplates("baseline", [
      { name: v2Name, _oibPolicyType: "V2Compliance", _oibFilePath: "WINDOWS/v2.json" },
      {
        displayName: gpoName,
        "@odata.type": "#microsoft.graph.groupPolicyConfiguration",
        _oibFilePath: "WINDOWS/gpo.json",
      },
      {
        displayName: intentName,
        "@odata.type": "#microsoft.graph.deviceManagementIntent",
        templateId: "intent-template-1",
        _oibFilePath: "WINDOWS/intent.json",
      },
    ]);
    const client = createClient(async () => ({}));
    try {
      const report = await detectConflicts(
        [
          { ...task("baseline", v2Name), templatePath: "WINDOWS/v2.json" },
          { ...task("baseline", gpoName), templatePath: "WINDOWS/gpo.json" },
          { ...task("baseline", intentName), templatePath: "WINDOWS/intent.json" },
        ],
        context(client, {
          cachedV2CompliancePolicies: [{ id: "v2-1", name: v2Name, description: MARKER }],
          cachedGroupPolicyConfigurations: [{ id: "gpo-1", displayName: gpoName, description: MARKER }],
          cachedSecurityIntents: [{ id: "intent-1", displayName: intentName, description: MARKER }],
        })
      );

      expect(report.checked).toBe(3);
      expect(report.unchecked).toEqual([]);
      expect(report.conflicts).toHaveLength(3);
      expect(report.conflicts.map((item) => item.existingId)).toEqual(["v2-1", "gpo-1", "intent-1"]);
      expect(report.conflicts.every((item) => item.marker === "present")).toBe(true);
      expectNoWrites(client);

      const keys = getRequiredConflictCacheKeys(
        ["baseline"],
        [
          { ...task("baseline", v2Name), templatePath: "WINDOWS/v2.json" },
          { ...task("baseline", gpoName), templatePath: "WINDOWS/gpo.json" },
          { ...task("baseline", intentName), templatePath: "WINDOWS/intent.json" },
        ]
      );
      expect(keys.has("cachedV2CompliancePolicies")).toBe(true);
      expect(keys.has("cachedGroupPolicyConfigurations")).toBe(true);
      expect(keys.has("cachedSecurityIntents")).toBe(true);
    } finally {
      clearCategoryCache("baseline");
    }
  });

  it("does not request GroupPolicyConfigurations or SecurityIntents caches when baseline templates do not route there", () => {
    const scName = "[IHD] Baseline Settings Catalog";
    cacheTemplates("baseline", [
      { name: scName, _oibPolicyType: "SettingsCatalog", _oibFilePath: "WINDOWS/sc.json" },
    ]);
    try {
      const keys = getRequiredConflictCacheKeys(
        ["baseline"],
        [{ ...task("baseline", scName), templatePath: "WINDOWS/sc.json" }]
      );
      expect(keys.has("cachedSettingsCatalogPolicies")).toBe(true);
      expect(keys.has("cachedV2CompliancePolicies")).toBe(false);
      expect(keys.has("cachedGroupPolicyConfigurations")).toBe(false);
      expect(keys.has("cachedSecurityIntents")).toBe(false);
    } finally {
      clearCategoryCache("baseline");
    }
  });

  it("marks V2Compliance baseline policies as unchecked when absent from V2 cache and Settings Catalog cache failed to load", async () => {
    const v2Name = "[IHD] Baseline V2 Compliance";
    cacheTemplates("baseline", [
      { name: v2Name, _oibPolicyType: "V2Compliance", _oibFilePath: "WINDOWS/v2-missing-sc.json" },
    ]);
    const client = createClient(async () => ({}));
    try {
      const report = await detectConflicts(
        [{ ...task("baseline", v2Name), templatePath: "WINDOWS/v2-missing-sc.json" }],
        context(client, {
          cachedV2CompliancePolicies: [],
          prefetchErrors: { cachedSettingsCatalogPolicies: "[503] Service Unavailable" },
        })
      );

      expect(report.checked).toBe(0);
      expect(report.conflicts).toEqual([]);
      expect(report.unchecked).toEqual([
        {
          category: "baseline",
          itemName: v2Name,
          reason:
            "Could not read the existing Settings Catalog policies from the tenant ([503] Service Unavailable).",
        },
      ]);
      expectNoWrites(client);
    } finally {
      clearCategoryCache("baseline");
    }
  });

  it("reports cannot compare when the object read fails", async () => {
    const client = createClient(async () => {
      throw new Error("[500] Internal Server Error");
    });
    const ctx = context(client, {
      cachedIntuneGroups: [{ id: "g-1", displayName: groupTemplate.displayName, description: "Admin group" } as never],
    });
    const report = await detectConflicts([task("groups", groupTemplate.displayName)], ctx);
    expect(report.conflicts[0]).toMatchObject({
      marker: "missing",
      comparison: { status: "cannotCompare", reason: "The object could not be read: [500] Internal Server Error" },
    });
  });

  it("stops between reads when cancelled", async () => {
    const client = createClient(async () => graphGroup());
    let cancelled = false;
    const ctx = context(client, {
      cachedIntuneGroups: [{ id: "g-1", displayName: groupTemplate.displayName, description: MARKER } as never],
    });
    client.get.mockImplementation(async () => {
      cancelled = true;
      return graphGroup();
    });
    await expect(
      detectConflicts([task("groups", groupTemplate.displayName, "a"), task("groups", groupTemplate.displayName, "b")], ctx, {
        shouldCancel: () => cancelled,
      })
    ).rejects.toBeInstanceOf(CheckCancelledError);
    expect(client.get).toHaveBeenCalledTimes(1);
  });
});

describe("loadTenantCaches", () => {
  it("loads only the caches of the selected categories and records failures", async () => {
    const client = createClient(async () => ({}));
    client.getCollection.mockImplementation(async (endpoint: string) => {
      if (endpoint.includes("conditionalAccess")) throw new Error("[403] Forbidden");
      return [];
    });
    const ctx = context(client);
    await loadTenantCaches(ctx, ["groups", "conditionalAccess"]);
    expect(ctx.cachedIntuneGroups).toEqual([]);
    expect(ctx.cachedConditionalAccessPolicies).toBeUndefined();
    expect(ctx.prefetchErrors).toEqual({ cachedConditionalAccessPolicies: "[403] Forbidden" });
    expect(ctx.cachedFilters).toBeUndefined();
    expectNoWrites(client);
  });
});
