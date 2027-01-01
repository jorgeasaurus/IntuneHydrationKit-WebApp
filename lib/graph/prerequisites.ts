/**
 * Microsoft Graph API functions for prerequisite validation
 * Based on IntuneHydrationKit PowerShell module: Test-IntunePrerequisites.ps1
 */

import { GraphClient } from "./client";
import {
  OrganizationInfo,
  SubscribedSku,
  LicenseCheckResult,
  LicenseDefinition,
  PrerequisiteCheckResult,
  PrerequisiteValidationProgress,
  INTUNE_SERVICE_PLANS,
  CONDITIONAL_ACCESS_SERVICE_PLANS,
  PREMIUM_P2_SERVICE_PLANS,
  WINDOWS_DRIVER_UPDATE_SERVICE_PLANS,
  WINDOWS_REMEDIATION_SERVICE_PLANS,
  WINDOWS_AUTOPATCH_SERVICE_PLANS,
  CLOUD_PKI_SERVICE_PLANS,
  ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS,
  ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS,
  DEFENDER_FOR_ENDPOINT_SERVICE_PLANS,
} from "@/types/prerequisites";

/**
 * Data-driven license catalog mirroring the PowerShell prerequisite checks.
 * Preserves LicenseCheckResult UI compatibility while eliminating duplicated filter/log branches.
 */
export const LICENSE_DEFINITIONS: readonly LicenseDefinition[] = [
  {
    feature: "intune",
    flagKey: "hasIntuneLicense",
    plansKey: "intuneServicePlans",
    label: "Intune license",
    logStyle: "symbol-error",
    matchUnit: "plans",
    servicePlans: INTUNE_SERVICE_PLANS,
  },
  {
    feature: "conditionalAccess",
    flagKey: "hasConditionalAccessLicense",
    plansKey: "conditionalAccessServicePlans",
    label: "Conditional Access (P1) license",
    logStyle: "symbol-warning",
    matchUnit: "plans",
    servicePlans: CONDITIONAL_ACCESS_SERVICE_PLANS,
  },
  {
    feature: "premiumP2",
    flagKey: "hasPremiumP2License",
    plansKey: "premiumP2ServicePlans",
    label: "Premium P2 license",
    logStyle: "symbol-warning",
    matchUnit: "plans",
    servicePlans: PREMIUM_P2_SERVICE_PLANS,
  },
  {
    feature: "windowsDriverUpdate",
    flagKey: "hasWindowsDriverUpdateLicense",
    plansKey: "windowsDriverUpdateServicePlans",
    label: "Windows Driver Update license",
    logStyle: "symbol-warning",
    matchUnit: "plans",
    servicePlans: WINDOWS_DRIVER_UPDATE_SERVICE_PLANS,
    missingWarning:
      "No Windows Driver Update compatible license found (Windows E3/E5, Microsoft 365 E3/E5, etc.). Windows Driver Update profiles will be skipped during creation.",
  },
  {
    feature: "windowsRemediation",
    flagKey: "hasWindowsRemediationLicense",
    plansKey: "windowsRemediationServicePlans",
    label: "Windows Remediations license",
    logStyle: "found",
    matchUnit: "plans",
    servicePlans: WINDOWS_REMEDIATION_SERVICE_PLANS,
    missingWarning:
      "No Windows Remediations compatible license found (Windows Enterprise E3/E5, Education A3/A5, or VDA). Windows Remediations will be skipped during creation.",
  },
  {
    feature: "windowsAutopatch",
    flagKey: "hasWindowsAutopatchLicense",
    plansKey: "windowsAutopatchServicePlans",
    label: "Windows Autopatch license",
    logStyle: "found",
    matchUnit: "plans",
    servicePlans: WINDOWS_AUTOPATCH_SERVICE_PLANS,
    missingWarning:
      "No Windows Autopatch compatible license found (Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3). Windows feature and quality update policies will be skipped during creation.",
  },
  {
    feature: "cloudPki",
    flagKey: "hasCloudPkiLicense",
    plansKey: "cloudPkiServicePlans",
    label: "Microsoft Cloud PKI license",
    logStyle: "found",
    matchUnit: "plans",
    servicePlans: CLOUD_PKI_SERVICE_PLANS,
    missingWarning:
      "No Microsoft Cloud PKI license found (Cloud PKI add-on or Microsoft 365 E5 required). Cloud PKI certification authorities and SCEP certificate profiles will be skipped during creation.",
  },
  {
    feature: "endpointPrivilegeManagement",
    flagKey: "hasEndpointPrivilegeManagementLicense",
    plansKey: "endpointPrivilegeManagementServicePlans",
    label: "Endpoint Privilege Management license",
    logStyle: "found",
    matchUnit: "matches",
    servicePlans: ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS,
    skuPartNumbers: ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS,
    missingWarning:
      "No Endpoint Privilege Management compatible license found (Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5). Endpoint Privilege Management policies will be skipped during creation.",
  },
  {
    feature: "defenderForEndpoint",
    flagKey: "hasDefenderForEndpointLicense",
    plansKey: "defenderForEndpointServicePlans",
    label: "Microsoft Defender for Endpoint license",
    logStyle: "found",
    matchUnit: "plans",
    servicePlans: DEFENDER_FOR_ENDPOINT_SERVICE_PLANS,
    missingWarning:
      "No Microsoft Defender for Endpoint license found (Defender for Endpoint Plan 1 or Plan 2, or Defender for Business). The Microsoft Defender for Endpoint security baseline will be skipped during creation.",
  },
];

/**
 * Fetch organization information
 */
export async function getOrganizationInfo(
  client: GraphClient
): Promise<OrganizationInfo> {
  console.log("[Prerequisites] Fetching organization info...");

  interface OrgResponse {
    id: string;
    displayName: string;
    tenantType?: string;
    verifiedDomains?: Array<{
      name: string;
      isDefault: boolean;
    }>;
  }

  // The /organization endpoint returns a collection
  const orgs = await client.getCollection<OrgResponse>("/organization?$select=id,displayName,tenantType,verifiedDomains", "beta");

  const org = orgs?.[0];
  if (!org) {
    throw new Error("No organization information found");
  }

  console.log(`[Prerequisites] Organization: ${org.displayName} (${org.id})`);

  return {
    id: org.id,
    displayName: org.displayName,
    ...(org.tenantType !== undefined ? { tenantType: org.tenantType } : {}),
    ...(org.verifiedDomains !== undefined ? { verifiedDomains: org.verifiedDomains } : {}),
  };
}

const ACTIVE_SKU_CAPABILITY_STATUSES = new Set(["Enabled", "Warning"]);

function resolveSkuQualifiedMatches(
  activeSkus: SubscribedSku[],
  servicePlans: readonly string[],
  skuPartNumbers: readonly string[],
): string[] {
  // Matches PowerShell Test-EndpointPrivilegeManagementLicense.ps1: a provisioned plan qualifies
  // directly, while suite/E5 SKU part numbers qualify only when the SKU has at least one
  // provisioned plan and no unprovisioned target plan on the same SKU.
  const planSet = new Set(servicePlans.map((plan) => plan.toLowerCase()));
  const skuSet = new Set(skuPartNumbers.map((sku) => sku.toLowerCase()));

  const provisionedPlans = activeSkus.flatMap((sku) =>
    (sku.servicePlans ?? [])
      .filter(
        (plan) =>
          plan.provisioningStatus === "Success" &&
          Boolean(plan.servicePlanName?.trim()) &&
          planSet.has(plan.servicePlanName.toLowerCase()),
      )
      .map((plan) => plan.servicePlanName),
  );

  const skusWithInactivePlan = new Set(
    activeSkus
      .filter((sku) =>
        (sku.servicePlans ?? []).some(
          (plan) =>
            Boolean(plan.servicePlanName?.trim()) &&
            planSet.has(plan.servicePlanName.toLowerCase()) &&
            plan.provisioningStatus !== "Success",
        ),
      )
      .map((sku) => (sku.skuPartNumber ?? "").toLowerCase())
      .filter(Boolean),
  );

  const qualifyingSkus = activeSkus
    .filter((sku) => {
      const skuKey = (sku.skuPartNumber ?? "").toLowerCase();
      if (!skuKey || !skuSet.has(skuKey) || skusWithInactivePlan.has(skuKey)) {
        return false;
      }
      return (sku.servicePlans ?? []).some(
        (plan) => plan.provisioningStatus === "Success" && Boolean(plan.servicePlanName?.trim()),
      );
    })
    .map((sku) => sku.skuPartNumber);

  return [...new Set([...provisionedPlans, ...qualifyingSkus])];
}

function formatLicenseStatus(def: LicenseDefinition, present: boolean): string {
  if (def.logStyle === "found") return present ? "found" : "not found";
  if (def.logStyle === "symbol-error") return present ? "✓" : "✗";
  return present ? "✓" : "⚠";
}

/**
 * Fetch subscribed SKUs and check for Intune and feature licenses
 */
export async function checkLicenses(
  client: GraphClient
): Promise<LicenseCheckResult> {
  console.log("[Prerequisites] Checking licenses...");

  const skus = await client.getCollection<SubscribedSku>(
    "/subscribedSkus?$select=skuId,skuPartNumber,capabilityStatus,servicePlans",
    "beta"
  );

  console.log(`[Prerequisites] Found ${skus.length} SKUs`);

  // Extract active, provisioned service plan names from enabled/grace-period SKUs
  // Matches PowerShell module Get-HydrationEnabledServicePlan.ps1
  const activeSkus = skus.filter((sku) => ACTIVE_SKU_CAPABILITY_STATUSES.has(sku.capabilityStatus));
  const provisionedPlanNames = [
    ...new Set(
      activeSkus.flatMap((sku) =>
        (sku.servicePlans ?? [])
          .filter((plan) => plan.provisioningStatus === "Success" && Boolean(plan.servicePlanName))
          .map((plan) => plan.servicePlanName),
      ),
    ),
  ];

  const result: LicenseCheckResult = {
    hasIntuneLicense: false,
    hasConditionalAccessLicense: false,
    hasPremiumP2License: false,
    hasWindowsDriverUpdateLicense: false,
    hasWindowsRemediationLicense: false,
    hasWindowsAutopatchLicense: false,
    hasCloudPkiLicense: false,
    hasEndpointPrivilegeManagementLicense: false,
    hasDefenderForEndpointLicense: false,
    intuneServicePlans: [],
    conditionalAccessServicePlans: [],
    premiumP2ServicePlans: [],
    windowsDriverUpdateServicePlans: [],
    windowsRemediationServicePlans: [],
    windowsAutopatchServicePlans: [],
    cloudPkiServicePlans: [],
    endpointPrivilegeManagementServicePlans: [],
    defenderForEndpointServicePlans: [],
    allSkus: skus,
  };

  for (const def of LICENSE_DEFINITIONS) {
    const matches = def.skuPartNumbers
      ? resolveSkuQualifiedMatches(activeSkus, def.servicePlans, def.skuPartNumbers)
      : provisionedPlanNames.filter((name) => def.servicePlans.includes(name));
    const hasLicense = matches.length > 0;
    result[def.plansKey] = matches;
    result[def.flagKey] = hasLicense;
    console.log(
      `[Prerequisites] ${def.label}: ${formatLicenseStatus(def, hasLicense)} (${matches.length} ${def.matchUnit})`,
    );
  }

  return result;
}

function recordLicenseFindings(
  licenses: LicenseCheckResult,
  result: PrerequisiteCheckResult,
  onProgress?: (progress: PrerequisiteValidationProgress) => void,
): void {
  if (!licenses.hasIntuneLicense) {
    result.errors.push(
      "No Intune license found. At least one of the following is required: " +
        INTUNE_SERVICE_PLANS.join(", "),
    );
  }
  onProgress?.({
    step: "intuneLicense",
    status: licenses.hasIntuneLicense ? "success" : "error",
  });

  if (!licenses.hasConditionalAccessLicense) {
    result.warnings.push(
      "No Entra ID Premium (P1) license found. All Conditional Access policies will be skipped during creation.",
    );
  } else if (!licenses.hasPremiumP2License) {
    result.warnings.push(
      "No Azure AD Premium P2 license found. Conditional Access policies that use risk-based conditions (signInRiskLevels, userRiskLevels, insiderRiskLevels) will be skipped during creation.",
    );
  }
  onProgress?.({
    step: "conditionalAccess",
    status: licenses.hasPremiumP2License ? "success" : "warning",
  });

  for (const def of LICENSE_DEFINITIONS) {
    if (def.missingWarning && !licenses[def.flagKey]) {
      result.warnings.push(def.missingWarning);
    }
    if (def.feature === "windowsDriverUpdate") {
      onProgress?.({
        step: "driverUpdates",
        status: licenses.hasWindowsDriverUpdateLicense ? "success" : "warning",
      });
    }
  }
}

/**
 * Run all prerequisite checks
 */
export async function validatePrerequisites(
  client: GraphClient,
  onProgress?: (progress: PrerequisiteValidationProgress) => void
): Promise<PrerequisiteCheckResult> {
  console.log("[Prerequisites] Starting validation...");

  const result: PrerequisiteCheckResult = {
    organization: null,
    licenses: null,
    permissions: null,
    isValid: false,
    warnings: [],
    errors: [],
    timestamp: new Date(),
  };

  try {
    // Check 1: Organization info
    onProgress?.({ step: "organization", status: "checking" });
    try {
      result.organization = await getOrganizationInfo(client);
      onProgress?.({ step: "organization", status: "success" });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown error";
      result.errors.push(`Failed to get organization info: ${message}`);
      onProgress?.({ step: "organization", status: "error" });
      console.error("[Prerequisites] Organization check failed:", error);
    }

    // Check 2: Licenses
    onProgress?.({ step: "intuneLicense", status: "checking" });
    try {
      result.licenses = await checkLicenses(client);
      recordLicenseFindings(result.licenses, result, onProgress);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown error";
      result.errors.push(`Failed to check licenses: ${message}`);
      onProgress?.({ step: "intuneLicense", status: "error" });
      onProgress?.({ step: "conditionalAccess", status: "error" });
      onProgress?.({ step: "driverUpdates", status: "error" });
      console.error("[Prerequisites] License check failed:", error);
    }

    // Check 3: Permissions - Skipped (verified during MSAL login consent flow)
    result.isValid =
      result.organization !== null &&
      result.licenses !== null &&
      result.licenses.hasIntuneLicense;

    console.log(
      `[Prerequisites] Validation complete: ${result.isValid ? "PASS" : "FAIL"} (${result.errors.length} errors, ${result.warnings.length} warnings)`
    );

    return result;
  } catch (error) {
    console.error("[Prerequisites] Unexpected error during validation:", error);
    result.errors.push(
      `Unexpected error: ${error instanceof Error ? error.message : "Unknown error"}`
    );
    return result;
  }
}
