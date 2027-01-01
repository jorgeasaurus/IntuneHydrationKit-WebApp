import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTasksInBatches } from "@/lib/hydration/batchExecutor";
import { findExistingAppProtectionPolicy } from "@/lib/hydration/existingObjects";
import type { ExecutionContext } from "@/lib/hydration/types";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import { HYDRATION_MARKER, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import type { HydrationTask } from "@/types/hydration";

describe("PR1 parity and defect regression tests", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    clearCategoryCache("groups");
    clearCategoryCache("baseline");
    vi.restoreAllMocks();
  });

  it("D1: propagates Settings Catalog secret-placeholder warnings in batch create results", async () => {
    const policyName = "[IHD] Win - OIB - Secret Warning Policy";
    const templatePath = "WINDOWS/SettingsCatalog/secret-warning.json";
    const template = {
      name: policyName,
      displayName: policyName,
      _oibPolicyType: "SettingsCatalog",
      _oibFilePath: templatePath,
      platforms: "windows10",
      technologies: "mdm",
      settings: [
        {
          settingInstance: {
            settingDefinitionId: "device_vendor_msft_policy_config_wifi_password",
            simpleSettingValue: { value: "CHANGE_ME_WIFI_SECRET" },
          },
        },
      ],
    };

    const batch = vi.fn().mockResolvedValue({
      responses: [{ id: "req-0", status: 201, body: { id: "sc-created-1", name: policyName } }],
    });
    const task: HydrationTask = {
      id: "baseline-secret-1",
      category: "baseline",
      operation: "create",
      itemName: policyName,
      templatePath,
      status: "pending",
    };
    const context: ExecutionContext = {
      client: { batch } as unknown as ExecutionContext["client"],
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      cachedSettingsCatalogPolicies: [],
      cachedBaselineTemplates: [template as never],
    };

    const results = await executeTasksInBatches([task], context);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      success: true,
      skipped: false,
      createdId: "sc-created-1",
      warning: expect.stringContaining("placeholder values that require manual configuration with actual secrets"),
    });
    expect(task.warning).toBe(results[0].warning);
  });

  it("D5: matches legacy unprefixed App Protection policies unless strict prefix mode is active", () => {
    const tenantPolicies = [
      { id: "legacy-1", displayName: "iOS App Protection Policy" },
      { id: "prefixed-1", displayName: "[IHD] Android App Protection Policy" },
    ];

    // Standard mode: dual-lookup matches both prefixed and legacy unprefixed names.
    expect(findExistingAppProtectionPolicy(tenantPolicies, "[IHD] iOS App Protection Policy")).toEqual(
      tenantPolicies[0]
    );
    expect(findExistingAppProtectionPolicy(tenantPolicies, "Android App Protection Policy")).toEqual(
      tenantPolicies[1]
    );

    // Strict prefix mode: exact case-sensitive match only (legacy unprefixed is ignored).
    const resetPrefix = configureImportPrefix({ prefix: "[smokeweb] ", strict: true });
    try {
      expect(findExistingAppProtectionPolicy(tenantPolicies, "[smokeweb] iOS App Protection Policy")).toBeUndefined();
      expect(
        findExistingAppProtectionPolicy(
          [{ id: "strict-1", displayName: "[smokeweb] iOS App Protection Policy" }],
          "[smokeweb] iOS App Protection Policy"
        )
      ).toEqual({ id: "strict-1", displayName: "[smokeweb] iOS App Protection Policy" });
    } finally {
      resetPrefix();
    }
  });

  it("D8: applies the hydration marker to batch group create bodies even when the template has no marker", async () => {
    const groupName = "[IHD] Unmarked Programmatic Group";
    cacheTemplates("groups", [
      {
        displayName: groupName,
        description: "Dynamic Windows devices",
        membershipRule: '(device.deviceOSType -eq "Windows")',
      },
    ]);

    const batch = vi.fn().mockResolvedValue({
      responses: [{ id: "req-0", status: 201, body: { id: "grp-created-1", displayName: groupName } }],
    });
    const task: HydrationTask = {
      id: "group-unmarked-1",
      category: "groups",
      operation: "create",
      itemName: groupName,
      status: "pending",
    };
    const context: ExecutionContext = {
      client: { batch } as unknown as ExecutionContext["client"],
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      cachedIntuneGroups: [],
    };

    const results = await executeTasksInBatches([task], context);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ success: true, createdId: "grp-created-1" });
    expect(batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          url: "/groups",
          body: expect.objectContaining({
            displayName: groupName,
            description: `Dynamic Windows devices - ${HYDRATION_MARKER}`,
          }),
        }),
      ],
      "v1.0"
    );
  });
});
