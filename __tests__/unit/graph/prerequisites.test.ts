import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphClient } from "@/lib/graph/client";
import {
  checkLicenses,
  checkPermissions,
  getOrganizationInfo,
  validatePrerequisites,
} from "@/lib/graph/prerequisites";
import type { SubscribedSku } from "@/types/prerequisites";

function makeSku(
  servicePlanNames: string[],
  options?: { capabilityStatus?: string; provisioningStatus?: string; skuPartNumber?: string }
): SubscribedSku {
  return {
    skuId: `sku-${options?.skuPartNumber ?? "test"}-${servicePlanNames.join("-") || "empty"}`,
    skuPartNumber: options?.skuPartNumber ?? "TEST_SKU",
    capabilityStatus: options?.capabilityStatus ?? "Enabled",
    servicePlans: servicePlanNames.map((servicePlanName, index) => ({
      servicePlanId: `plan-${index}-${servicePlanName}`,
      servicePlanName,
      appliesTo: "User",
      provisioningStatus: options?.provisioningStatus ?? "Success",
    })),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("graph/prerequisites", () => {
  it("returns the first organization from the beta organization collection", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const getCollection = vi.fn().mockResolvedValue([
      { id: "tenant-1", displayName: "Contoso", tenantType: "AAD", verifiedDomains: [{ name: "contoso.com", isDefault: true }] },
      { id: "tenant-2", displayName: "Ignored Tenant" },
    ]);
    const client = { getCollection } as unknown as GraphClient;

    await expect(getOrganizationInfo(client)).resolves.toEqual({
      id: "tenant-1",
      displayName: "Contoso",
      tenantType: "AAD",
      verifiedDomains: [{ name: "contoso.com", isDefault: true }],
    });

    expect(getCollection).toHaveBeenCalledWith(
      "/organization?$select=id,displayName,tenantType,verifiedDomains",
      "beta"
    );
  });

  it("throws when organization information is unavailable", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const client = { getCollection: vi.fn().mockResolvedValue([]) } as unknown as GraphClient;

    await expect(getOrganizationInfo(client)).rejects.toThrow("No organization information found");
  });

  it("detects Intune, conditional access, premium P2, and driver update licenses from subscribed SKUs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const getCollection = vi.fn().mockResolvedValue([
      makeSku(["INTUNE_A", "AAD_PREMIUM", "AAD_PREMIUM_P2"]),
      makeSku(["SPE_E3", "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE", "AAD_PREMIUM"]),
    ]);
    const client = { getCollection } as unknown as GraphClient;

    const result = await checkLicenses(client);

    expect(result.hasIntuneLicense).toBe(true);
    expect(result.hasConditionalAccessLicense).toBe(true);
    expect(result.hasPremiumP2License).toBe(true);
    expect(result.hasWindowsDriverUpdateLicense).toBe(true);
    expect(result.intuneServicePlans).toEqual(["INTUNE_A"]);
    expect(result.conditionalAccessServicePlans).toEqual(["AAD_PREMIUM", "AAD_PREMIUM_P2", "SPE_E3"]);
    expect(result.premiumP2ServicePlans).toEqual(["AAD_PREMIUM_P2"]);
    expect(result.windowsDriverUpdateServicePlans).toEqual([
      "SPE_E3",
      "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",
    ]);
    expect(result.hasWindowsRemediationLicense).toBe(true);
    expect(result.windowsRemediationServicePlans).toEqual(["SPE_E3"]);
    expect(result.hasWindowsAutopatchLicense).toBe(true);
    expect(result.windowsAutopatchServicePlans).toEqual([
      "SPE_E3",
      "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",
    ]);
    expect(result.hasCloudPkiLicense).toBe(false);
    expect(result.cloudPkiServicePlans).toEqual([]);
    expect(getCollection).toHaveBeenCalledWith(
      "/subscribedSkus?$select=skuId,skuPartNumber,capabilityStatus,servicePlans",
      "beta"
    );
  });

  it("does not treat Entra ID P1 (AAD_PREMIUM) alone as an Intune license", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const client = {
      getCollection: vi.fn().mockResolvedValue([makeSku(["AAD_PREMIUM"])]),
    } as unknown as GraphClient;

    const result = await checkLicenses(client);

    expect(result.hasIntuneLicense).toBe(false);
    expect(result.intuneServicePlans).toEqual([]);
    expect(result.hasConditionalAccessLicense).toBe(true);
    // Entra ID P1 and Intune Plan 1 do not include Windows Enterprise rights.
    expect(result.hasWindowsRemediationLicense).toBe(false);
    expect(result.hasWindowsAutopatchLicense).toBe(false);
    expect(result.hasCloudPkiLicense).toBe(false);
  });

  it("detects Microsoft Cloud PKI license from CLOUD_PKI service plan only", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const licensed = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A", "CLOUD_PKI"])]),
    } as unknown as GraphClient);
    expect(licensed.hasCloudPkiLicense).toBe(true);
    expect(licensed.cloudPkiServicePlans).toEqual(["CLOUD_PKI"]);

    const unlicensed = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A", "AAD_PREMIUM"])]),
    } as unknown as GraphClient);
    expect(unlicensed.hasCloudPkiLicense).toBe(false);
    expect(unlicensed.cloudPkiServicePlans).toEqual([]);
  });

  it("treats Microsoft 365 Business Premium as a Windows Autopatch license but not Intune Plan 1 alone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const businessPremium = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["SPB", "INTUNE_A", "AAD_PREMIUM"])]),
    } as unknown as GraphClient);
    expect(businessPremium.hasWindowsAutopatchLicense).toBe(true);
    expect(businessPremium.windowsAutopatchServicePlans).toEqual(["SPB"]);
    // Business Premium does not include Windows Enterprise rights for Remediations.
    expect(businessPremium.hasWindowsRemediationLicense).toBe(false);

    const intunePlan1 = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A", "AAD_PREMIUM"])]),
    } as unknown as GraphClient);
    expect(intunePlan1.hasWindowsAutopatchLicense).toBe(false);
    expect(intunePlan1.windowsAutopatchServicePlans).toEqual([]);
    expect(intunePlan1.hasEndpointPrivilegeManagementLicense).toBe(false);
    expect(intunePlan1.endpointPrivilegeManagementServicePlans).toEqual([]);
  });

  it("detects Endpoint Privilege Management licenses matching Test-EndpointPrivilegeManagementLicense.ps1", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    // Intune-EPM service plan in Intune Suite or standalone add-on
    for (const skuPartNumber of ["Microsoft_Intune_Suite", "Microsoft_Intune_EPM_Standalone"]) {
      const result = await checkLicenses({
        getCollection: vi.fn().mockResolvedValue([makeSku(["Intune-EPM"], { skuPartNumber })]),
      } as unknown as GraphClient);
      expect(result.hasEndpointPrivilegeManagementLicense).toBe(true);
      expect(result.endpointPrivilegeManagementServicePlans).toContain("Intune-EPM");
    }

    // Microsoft 365 E5 SKUs without an explicit Intune-EPM plan
    for (const skuPartNumber of ["SPE_E5", "SPE_E5_NOPSTNCONF", "Microsoft_365_E5_(no_Teams)"]) {
      const result = await checkLicenses({
        getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A"], { skuPartNumber })]),
      } as unknown as GraphClient);
      expect(result.hasEndpointPrivilegeManagementLicense).toBe(true);
      expect(result.endpointPrivilegeManagementServicePlans).toContain(skuPartNumber);
    }

    // Unprovisioned Intune-EPM on an E5 or Suite SKU with other provisioned plans must NOT qualify
    for (const [skuPartNumber, provisioningStatus] of [
      ["Microsoft_Intune_Suite", "Disabled"],
      ["Microsoft_Intune_Suite", "PendingActivation"],
      ["SPE_E5", "Disabled"],
    ] as const) {
      const result = await checkLicenses({
        getCollection: vi.fn().mockResolvedValue([
          {
            skuId: `sku-${skuPartNumber}`,
            skuPartNumber,
            capabilityStatus: "Enabled",
            servicePlans: [
              { servicePlanId: "p1", servicePlanName: "Intune-EPM", appliesTo: "User", provisioningStatus },
              { servicePlanId: "p2", servicePlanName: "INTUNE_A", appliesTo: "User", provisioningStatus: "Success" },
            ],
          },
        ]),
      } as unknown as GraphClient);
      expect(result.hasEndpointPrivilegeManagementLicense).toBe(false);
    }

    // Disabled Intune-EPM on SPE_E5 covered by an active standalone EPM add-on
    const coveredByAddon = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([
        {
          skuId: "sku-e5",
          skuPartNumber: "SPE_E5",
          capabilityStatus: "Enabled",
          servicePlans: [
            { servicePlanId: "p1", servicePlanName: "Intune-EPM", appliesTo: "User", provisioningStatus: "Disabled" },
            { servicePlanId: "p2", servicePlanName: "INTUNE_A", appliesTo: "User", provisioningStatus: "Success" },
          ],
        },
        makeSku(["Intune-EPM"], { skuPartNumber: "Microsoft_Intune_EPM_Standalone" }),
      ]),
    } as unknown as GraphClient);
    expect(coveredByAddon.hasEndpointPrivilegeManagementLicense).toBe(true);

    // Suspended E5 SKU does not qualify
    const suspended = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([
        makeSku(["INTUNE_A"], { skuPartNumber: "SPE_E5", capabilityStatus: "Suspended" }),
      ]),
    } as unknown as GraphClient);
    expect(suspended.hasEndpointPrivilegeManagementLicense).toBe(false);
  });

  it("detects Microsoft Defender for Endpoint licenses matching Test-DefenderForEndpointLicense.ps1", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    for (const plan of ["WINDEFATP", "MDE_LITE", "MDE_SMB"]) {
      const result = await checkLicenses({
        getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A", plan])]),
      } as unknown as GraphClient);
      expect(result.hasDefenderForEndpointLicense).toBe(true);
      expect(result.defenderForEndpointServicePlans).toEqual([plan]);
    }

    // Entra ID P1 and Intune Plan 1 alone do not include Defender for Endpoint.
    const intunePlan1 = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["INTUNE_A", "AAD_PREMIUM"])]),
    } as unknown as GraphClient);
    expect(intunePlan1.hasDefenderForEndpointLicense).toBe(false);
    expect(intunePlan1.defenderForEndpointServicePlans).toEqual([]);

    // A suspended SKU or an unprovisioned plan does not qualify.
    const suspended = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["WINDEFATP"], { capabilityStatus: "Suspended" })]),
    } as unknown as GraphClient);
    expect(suspended.hasDefenderForEndpointLicense).toBe(false);
    const unprovisioned = await checkLicenses({
      getCollection: vi.fn().mockResolvedValue([makeSku(["MDE_LITE"], { provisioningStatus: "Disabled" })]),
    } as unknown as GraphClient);
    expect(unprovisioned.hasDefenderForEndpointLicense).toBe(false);
  });

  it("ignores suspended or unprovisioned SKUs while allowing Warning grace-period SKUs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const client = {
      getCollection: vi.fn().mockResolvedValue([
        makeSku(["INTUNE_A", "AAD_PREMIUM_P2"], { capabilityStatus: "Suspended" }),
        makeSku(["INTUNE_A"], { capabilityStatus: "Enabled", provisioningStatus: "Disabled" }),
        makeSku(["INTUNE_EDU"], { capabilityStatus: "Warning", provisioningStatus: "Success" }),
      ]),
    } as unknown as GraphClient;

    const result = await checkLicenses(client);

    expect(result.hasIntuneLicense).toBe(true);
    expect(result.intuneServicePlans).toEqual(["INTUNE_EDU"]);
    expect(result.hasPremiumP2License).toBe(false);
  });

  it("reports granted and missing delegated scopes from oauth permission grants", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const getCollection = vi.fn().mockResolvedValue([
      {
        scope: "DeviceManagementConfiguration.ReadWrite.All Group.ReadWrite.All Group.ReadWrite.All",
        clientId: "client-1",
        consentType: "Principal",
      },
      {
        scope: "Organization.Read.All",
        clientId: "client-2",
        consentType: "Principal",
      },
    ]);
    const client = { getCollection } as unknown as GraphClient;

    const result = await checkPermissions(client);

    expect(result.hasRequiredPermissions).toBe(false);
    expect(result.grantedPermissions).toEqual([
      "DeviceManagementConfiguration.ReadWrite.All",
      "Group.ReadWrite.All",
      "Organization.Read.All",
    ]);
    expect(result.missingPermissions).toContain("Policy.ReadWrite.ConditionalAccess");
    expect(result.missingPermissions).not.toContain("Group.ReadWrite.All");
    expect(getCollection).toHaveBeenCalledWith(
      "/me/oauth2PermissionGrants?$select=scope,clientId,consentType",
      "beta"
    );
  });

  it("falls back to runtime consent when oauth permission grants cannot be queried", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = {
      getCollection: vi.fn().mockRejectedValue(new Error("Not supported")),
    } as unknown as GraphClient;

    await expect(checkPermissions(client)).resolves.toEqual({
      hasRequiredPermissions: true,
      missingPermissions: [],
      grantedPermissions: [],
    });
    expect(warnSpy).toHaveBeenCalled();
  });

  it("marks prerequisite validation invalid when Intune licensing is missing and returns warnings", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const getCollection = vi
      .fn()
      .mockResolvedValueOnce([{ id: "tenant-1", displayName: "Contoso" }])
      .mockResolvedValueOnce([makeSku([])]);
    const client = { getCollection } as unknown as GraphClient;

    const result = await validatePrerequisites(client);

    expect(result.organization?.displayName).toBe("Contoso");
    expect(result.licenses?.hasIntuneLicense).toBe(false);
    expect(result.isValid).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining("No Intune license found."),
    ]);
    expect(result.warnings).toEqual([
      "No Entra ID Premium (P1) license found. All Conditional Access policies will be skipped during creation.",
      "No Windows Driver Update compatible license found (Windows E3/E5, Microsoft 365 E3/E5, etc.). Windows Driver Update profiles will be skipped during creation.",
      "No Windows Remediations compatible license found (Windows Enterprise E3/E5, Education A3/A5, or VDA). Windows Remediations will be skipped during creation.",
      "No Windows Autopatch compatible license found (Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3). Windows feature and quality update policies will be skipped during creation.",
      "No Microsoft Cloud PKI license found (Cloud PKI add-on or Microsoft 365 E5 required). Cloud PKI certification authorities and SCEP certificate profiles will be skipped during creation.",
      "No Endpoint Privilege Management compatible license found (Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5). Endpoint Privilege Management policies will be skipped during creation.",
      "No Microsoft Defender for Endpoint license found (Defender for Endpoint Plan 1 or Plan 2, or Defender for Business). The Microsoft Defender for Endpoint security baseline will be skipped during creation.",
    ]);
  });

  it("marks prerequisite validation valid but warns when only P1 conditional access licensing is present", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const getCollection = vi
      .fn()
      .mockResolvedValueOnce([{ id: "tenant-1", displayName: "Contoso" }])
      .mockResolvedValueOnce([makeSku(["INTUNE_A", "AAD_PREMIUM"])]);
    const client = { getCollection } as unknown as GraphClient;

    const result = await validatePrerequisites(client);

    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      "No Azure AD Premium P2 license found. Conditional Access policies that use risk-based conditions (signInRiskLevels, userRiskLevels, insiderRiskLevels) will be skipped during creation.",
      "No Windows Driver Update compatible license found (Windows E3/E5, Microsoft 365 E3/E5, etc.). Windows Driver Update profiles will be skipped during creation.",
      "No Windows Remediations compatible license found (Windows Enterprise E3/E5, Education A3/A5, or VDA). Windows Remediations will be skipped during creation.",
      "No Windows Autopatch compatible license found (Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3). Windows feature and quality update policies will be skipped during creation.",
      "No Microsoft Cloud PKI license found (Cloud PKI add-on or Microsoft 365 E5 required). Cloud PKI certification authorities and SCEP certificate profiles will be skipped during creation.",
      "No Endpoint Privilege Management compatible license found (Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5). Endpoint Privilege Management policies will be skipped during creation.",
      "No Microsoft Defender for Endpoint license found (Defender for Endpoint Plan 1 or Plan 2, or Defender for Business). The Microsoft Defender for Endpoint security baseline will be skipped during creation.",
    ]);
  });

  it("reports real progress for each sequential prerequisite step", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const getCollection = vi
      .fn()
      .mockResolvedValueOnce([{ id: "tenant-1", displayName: "Contoso" }])
      .mockResolvedValueOnce([
        makeSku([
          "INTUNE_A",
          "AAD_PREMIUM_P2",
          "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",
        ]),
      ]);
    const client = { getCollection } as unknown as GraphClient;
    const onProgress = vi.fn();

    await validatePrerequisites(client, onProgress);

    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
      { step: "organization", status: "checking" },
      { step: "organization", status: "success" },
      { step: "intuneLicense", status: "checking" },
      { step: "intuneLicense", status: "success" },
      { step: "conditionalAccess", status: "success" },
      { step: "driverUpdates", status: "success" },
    ]);
  });
});
