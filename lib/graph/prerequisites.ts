/**
 * Microsoft Graph API functions for prerequisite validation
 * Based on IntuneHydrationKit PowerShell module: Test-IntunePrerequisites.ps1
 */

import { GraphClient } from "./client";
import {
  OrganizationInfo,
  SubscribedSku,
  LicenseCheckResult,
  PermissionCheckResult,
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
  REQUIRED_GRAPH_SCOPES,
} from "@/types/prerequisites";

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

  if (!orgs || orgs.length === 0) {
    throw new Error("No organization information found");
  }

  const org = orgs[0];
  console.log(`[Prerequisites] Organization: ${org.displayName} (${org.id})`);

  return {
    id: org.id,
    displayName: org.displayName,
    tenantType: org.tenantType,
    verifiedDomains: org.verifiedDomains,
  };
}

const ACTIVE_SKU_CAPABILITY_STATUSES = new Set(["Enabled", "Warning"]);

/**
 * Fetch subscribed SKUs and check for Intune and Premium P2 licenses
 */
export async function checkLicenses(
  client: GraphClient
): Promise<LicenseCheckResult> {
  console.log("[Prerequisites] Checking licenses...");

  // Fetch all subscribed SKUs
  const skus = await client.getCollection<SubscribedSku>(
    "/subscribedSkus?$select=skuId,skuPartNumber,capabilityStatus,servicePlans",
    "beta"
  );

  console.log(`[Prerequisites] Found ${skus.length} SKUs`);

  // Extract active, provisioned service plan names from enabled/grace-period SKUs
  // Matches PowerShell module Get-HydrationEnabledServicePlan.ps1
  const allServicePlanNames = new Set(
    skus
      .filter((sku) => ACTIVE_SKU_CAPABILITY_STATUSES.has(sku.capabilityStatus))
      .flatMap((sku) =>
        (sku.servicePlans ?? [])
          .filter((plan) => plan.provisioningStatus === "Success" && Boolean(plan.servicePlanName))
          .map((plan) => plan.servicePlanName)
      )
  );

  // Check for Intune licenses
  const intuneServicePlans = [...allServicePlanNames].filter((name) =>
    INTUNE_SERVICE_PLANS.includes(name as never)
  );
  const hasIntuneLicense = intuneServicePlans.length > 0;

  // Check for Conditional Access licenses (Entra ID Premium P1+)
  const conditionalAccessServicePlans = [...allServicePlanNames].filter((name) =>
    CONDITIONAL_ACCESS_SERVICE_PLANS.includes(name as never)
  );
  const hasConditionalAccessLicense = conditionalAccessServicePlans.length > 0;

  // Check for Premium P2 licenses
  const premiumP2ServicePlans = [...allServicePlanNames].filter((name) =>
    PREMIUM_P2_SERVICE_PLANS.includes(name as never)
  );
  const hasPremiumP2License = premiumP2ServicePlans.length > 0;

  // Check for Windows Driver Update licenses
  const windowsDriverUpdateServicePlans = [...allServicePlanNames].filter((name) =>
    WINDOWS_DRIVER_UPDATE_SERVICE_PLANS.includes(name as never)
  );
  const hasWindowsDriverUpdateLicense = windowsDriverUpdateServicePlans.length > 0;

  // Check for Windows Remediations licenses (Windows Enterprise E3/E5, Education A3/A5, or VDA)
  const windowsRemediationServicePlans = [...allServicePlanNames].filter((name) =>
    WINDOWS_REMEDIATION_SERVICE_PLANS.includes(name as never)
  );
  const hasWindowsRemediationLicense = windowsRemediationServicePlans.length > 0;

  // Check for Windows Autopatch licenses (Windows feature update profiles and quality update policies)
  const windowsAutopatchServicePlans = [...allServicePlanNames].filter((name) =>
    WINDOWS_AUTOPATCH_SERVICE_PLANS.includes(name as never)
  );
  const hasWindowsAutopatchLicense = windowsAutopatchServicePlans.length > 0;

  // Check for Microsoft Cloud PKI licenses (Cloud PKI add-on or Microsoft 365 E5)
  const cloudPkiServicePlans = [...allServicePlanNames].filter((name) =>
    CLOUD_PKI_SERVICE_PLANS.includes(name as never)
  );
  const hasCloudPkiLicense = cloudPkiServicePlans.length > 0;

  // Check for Endpoint Privilege Management licenses (EPM add-on, Intune Suite, or Microsoft 365 E5).
  // Matches PowerShell module Test-EndpointPrivilegeManagementLicense.ps1: a provisioned Intune-EPM
  // plan qualifies directly, while E5/Suite SKU part numbers qualify only when the SKU has at least
  // one provisioned plan and no unprovisioned Intune-EPM plan on the same SKU.
  const epmServicePlanSet = new Set(
    ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS.map((plan) => plan.toLowerCase())
  );
  const epmSkuPartNumberSet = new Set(
    ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS.map((sku) => sku.toLowerCase())
  );
  const activeSkus = skus.filter((sku) => ACTIVE_SKU_CAPABILITY_STATUSES.has(sku.capabilityStatus));

  const provisionedEpmPlans = [
    ...new Set(
      activeSkus.flatMap((sku) =>
        (sku.servicePlans ?? [])
          .filter(
            (plan) =>
              plan.provisioningStatus === "Success" &&
              Boolean(plan.servicePlanName?.trim()) &&
              epmServicePlanSet.has(plan.servicePlanName.toLowerCase())
          )
          .map((plan) => plan.servicePlanName)
      )
    ),
  ];

  const skusWithInactiveEpmPlan = new Set(
    activeSkus
      .filter((sku) =>
        (sku.servicePlans ?? []).some(
          (plan) =>
            Boolean(plan.servicePlanName?.trim()) &&
            epmServicePlanSet.has(plan.servicePlanName.toLowerCase()) &&
            plan.provisioningStatus !== "Success"
        )
      )
      .map((sku) => (sku.skuPartNumber ?? "").toLowerCase())
      .filter(Boolean)
  );

  const qualifyingEpmSkus = [
    ...new Set(
      activeSkus
        .filter((sku) => {
          const skuKey = (sku.skuPartNumber ?? "").toLowerCase();
          if (!skuKey || !epmSkuPartNumberSet.has(skuKey) || skusWithInactiveEpmPlan.has(skuKey)) {
            return false;
          }
          return (sku.servicePlans ?? []).some(
            (plan) => plan.provisioningStatus === "Success" && Boolean(plan.servicePlanName?.trim())
          );
        })
        .map((sku) => sku.skuPartNumber)
    ),
  ];

  const endpointPrivilegeManagementServicePlans = [
    ...new Set([...provisionedEpmPlans, ...qualifyingEpmSkus]),
  ];
  const hasEndpointPrivilegeManagementLicense = endpointPrivilegeManagementServicePlans.length > 0;

  // Check for Microsoft Defender for Endpoint licenses (Plan 1, Plan 2, or Defender for Business).
  // Matches PowerShell module Test-DefenderForEndpointLicense.ps1.
  const defenderForEndpointServicePlans = [...allServicePlanNames].filter((name) =>
    DEFENDER_FOR_ENDPOINT_SERVICE_PLANS.includes(name as never)
  );
  const hasDefenderForEndpointLicense = defenderForEndpointServicePlans.length > 0;

  console.log(
    `[Prerequisites] Intune license: ${hasIntuneLicense ? "✓" : "✗"} (${intuneServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Conditional Access (P1) license: ${hasConditionalAccessLicense ? "✓" : "⚠"} (${conditionalAccessServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Premium P2 license: ${hasPremiumP2License ? "✓" : "⚠"} (${premiumP2ServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Windows Driver Update license: ${hasWindowsDriverUpdateLicense ? "✓" : "⚠"} (${windowsDriverUpdateServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Windows Remediations license: ${hasWindowsRemediationLicense ? "found" : "not found"} (${windowsRemediationServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Windows Autopatch license: ${hasWindowsAutopatchLicense ? "found" : "not found"} (${windowsAutopatchServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Microsoft Cloud PKI license: ${hasCloudPkiLicense ? "found" : "not found"} (${cloudPkiServicePlans.length} plans)`
  );
  console.log(
    `[Prerequisites] Endpoint Privilege Management license: ${hasEndpointPrivilegeManagementLicense ? "found" : "not found"} (${endpointPrivilegeManagementServicePlans.length} matches)`
  );
  console.log(
    `[Prerequisites] Microsoft Defender for Endpoint license: ${hasDefenderForEndpointLicense ? "found" : "not found"} (${defenderForEndpointServicePlans.length} plans)`
  );

  return {
    hasIntuneLicense,
    hasConditionalAccessLicense,
    hasPremiumP2License,
    hasWindowsDriverUpdateLicense,
    hasWindowsRemediationLicense,
    hasWindowsAutopatchLicense,
    hasCloudPkiLicense,
    hasEndpointPrivilegeManagementLicense,
    hasDefenderForEndpointLicense,
    intuneServicePlans,
    conditionalAccessServicePlans,
    premiumP2ServicePlans,
    windowsDriverUpdateServicePlans,
    windowsRemediationServicePlans,
    windowsAutopatchServicePlans,
    cloudPkiServicePlans,
    endpointPrivilegeManagementServicePlans,
    defenderForEndpointServicePlans,
    allSkus: skus,
  };
}

/**
 * Validate required Graph API permissions
 * Note: In delegated permissions (SPA), we check what scopes were consented,
 * not what the app has been granted in the portal.
 */
export async function checkPermissions(
  client: GraphClient
): Promise<PermissionCheckResult> {
  console.log("[Prerequisites] Checking permissions...");

  try {
    // Try to get the current user's consent info
    // This is a best-effort check - in delegated auth, we rely on consent at runtime
    interface OAuthPermissionGrant {
      scope: string;
      clientId: string;
      consentType: string;
    }

    // Get OAuth2PermissionGrants for the current user
    // Note: This may not work in all scenarios (requires additional permissions)
    let grantedScopes: string[] = [];

    try {
      const grants = await client.getCollection<OAuthPermissionGrant>(
        "/me/oauth2PermissionGrants?$select=scope,clientId,consentType",
        "beta"
      );

      if (grants && grants.length > 0) {
        // Combine all scopes from grants
        const allScopes = grants.flatMap((grant) =>
          grant.scope ? grant.scope.split(" ") : []
        );
        grantedScopes = [...new Set(allScopes)];
      }
    } catch (error) {
      console.warn(
        "[Prerequisites] Unable to check OAuth grants, will rely on runtime consent:",
        error
      );
      // In SPA with delegated permissions, we can't always check this ahead of time
      // Return partial result
      return {
        hasRequiredPermissions: true, // Assume true, will fail at runtime if not consented
        missingPermissions: [],
        grantedPermissions: [],
      };
    }

    // Check which required scopes are missing
    const missingPermissions = REQUIRED_GRAPH_SCOPES.filter(
      (scope) => !grantedScopes.includes(scope)
    );

    const hasRequiredPermissions = missingPermissions.length === 0;

    console.log(
      `[Prerequisites] Permissions: ${hasRequiredPermissions ? "✓" : "⚠"} (${grantedScopes.length} granted, ${missingPermissions.length} missing)`
    );

    return {
      hasRequiredPermissions,
      missingPermissions,
      grantedPermissions: grantedScopes,
    };
  } catch (error) {
    console.error("[Prerequisites] Error checking permissions:", error);
    // Return default result - permissions will be checked at runtime
    return {
      hasRequiredPermissions: true, // Assume true for SPA
      missingPermissions: [],
      grantedPermissions: [],
    };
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

      if (!result.licenses.hasIntuneLicense) {
        result.errors.push(
          "No Intune license found. At least one of the following is required: " +
            INTUNE_SERVICE_PLANS.join(", ")
        );
      }
      onProgress?.({
        step: "intuneLicense",
        status: result.licenses.hasIntuneLicense ? "success" : "error",
      });

      if (!result.licenses.hasConditionalAccessLicense) {
        result.warnings.push(
          "No Entra ID Premium (P1) license found. All Conditional Access policies will be skipped during creation."
        );
      } else if (!result.licenses.hasPremiumP2License) {
        result.warnings.push(
          "No Azure AD Premium P2 license found. Conditional Access policies that use risk-based conditions (signInRiskLevels, userRiskLevels, insiderRiskLevels) will be skipped during creation."
        );
      }
      onProgress?.({
        step: "conditionalAccess",
        status: result.licenses.hasPremiumP2License ? "success" : "warning",
      });

      if (!result.licenses.hasWindowsDriverUpdateLicense) {
        result.warnings.push(
          "No Windows Driver Update compatible license found (Windows E3/E5, Microsoft 365 E3/E5, etc.). Windows Driver Update profiles will be skipped during creation."
        );
      }
      onProgress?.({
        step: "driverUpdates",
        status: result.licenses.hasWindowsDriverUpdateLicense ? "success" : "warning",
      });

      if (!result.licenses.hasWindowsRemediationLicense) {
        result.warnings.push(
          "No Windows Remediations compatible license found (Windows Enterprise E3/E5, Education A3/A5, or VDA). Windows Remediations will be skipped during creation."
        );
      }

      if (!result.licenses.hasWindowsAutopatchLicense) {
        result.warnings.push(
          "No Windows Autopatch compatible license found (Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3). Windows feature and quality update policies will be skipped during creation."
        );
      }

      if (!result.licenses.hasCloudPkiLicense) {
        result.warnings.push(
          "No Microsoft Cloud PKI license found (Cloud PKI add-on or Microsoft 365 E5 required). Cloud PKI certification authorities and SCEP certificate profiles will be skipped during creation."
        );
      }

      if (!result.licenses.hasEndpointPrivilegeManagementLicense) {
        result.warnings.push(
          "No Endpoint Privilege Management compatible license found (Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5). Endpoint Privilege Management policies will be skipped during creation."
        );
      }

      if (!result.licenses.hasDefenderForEndpointLicense) {
        result.warnings.push(
          "No Microsoft Defender for Endpoint license found (Defender for Endpoint Plan 1 or Plan 2, or Defender for Business). The Microsoft Defender for Endpoint security baseline will be skipped during creation."
        );
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown error";
      result.errors.push(`Failed to check licenses: ${message}`);
      onProgress?.({ step: "intuneLicense", status: "error" });
      onProgress?.({ step: "conditionalAccess", status: "error" });
      onProgress?.({ step: "driverUpdates", status: "error" });
      console.error("[Prerequisites] License check failed:", error);
    }

    // Check 3: Permissions - Skipped
    // Permissions are verified during initial MSAL login flow
    // Users must consent to all required scopes before accessing the app
    // No need to check permissions after login as MSAL enforces this

    // Determine overall validity
    // Valid if: organization info retrieved AND has Intune license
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
