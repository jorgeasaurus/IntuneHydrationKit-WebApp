/**
 * Types for tenant prerequisite validation
 */

export interface OrganizationInfo {
  id: string;
  displayName: string;
  tenantType?: string;
  verifiedDomains?: Array<{
    name: string;
    isDefault: boolean;
  }>;
}

export interface ServicePlan {
  servicePlanId: string;
  servicePlanName: string;
  appliesTo: string;
  provisioningStatus?: string;
}

export interface SubscribedSku {
  skuId: string;
  skuPartNumber: string;
  servicePlans: ServicePlan[];
  capabilityStatus: string;
  consumedUnits?: number;
  prepaidUnits?: {
    enabled: number;
    suspended: number;
    warning: number;
  };
}

export type LicenseFeature =
  | "intune"
  | "conditionalAccess"
  | "premiumP2"
  | "windowsDriverUpdate"
  | "windowsRemediation"
  | "windowsAutopatch"
  | "cloudPki"
  | "endpointPrivilegeManagement"
  | "defenderForEndpoint";

export type LicenseFlagKey =
  | "hasIntuneLicense"
  | "hasConditionalAccessLicense"
  | "hasPremiumP2License"
  | "hasWindowsDriverUpdateLicense"
  | "hasWindowsRemediationLicense"
  | "hasWindowsAutopatchLicense"
  | "hasCloudPkiLicense"
  | "hasEndpointPrivilegeManagementLicense"
  | "hasDefenderForEndpointLicense";

export type LicensePlansKey =
  | "intuneServicePlans"
  | "conditionalAccessServicePlans"
  | "premiumP2ServicePlans"
  | "windowsDriverUpdateServicePlans"
  | "windowsRemediationServicePlans"
  | "windowsAutopatchServicePlans"
  | "cloudPkiServicePlans"
  | "endpointPrivilegeManagementServicePlans"
  | "defenderForEndpointServicePlans";

export interface LicenseDefinition {
  readonly feature: LicenseFeature;
  readonly flagKey: LicenseFlagKey;
  readonly plansKey: LicensePlansKey;
  readonly label: string;
  readonly logStyle: "symbol-error" | "symbol-warning" | "found";
  readonly matchUnit: "plans" | "matches";
  readonly servicePlans: readonly string[];
  readonly skuPartNumbers?: readonly string[];
  readonly missingWarning?: string;
}

export interface LicenseCheckResult {
  hasIntuneLicense: boolean;
  hasConditionalAccessLicense: boolean;
  hasPremiumP2License: boolean;
  hasWindowsDriverUpdateLicense: boolean;
  hasWindowsRemediationLicense: boolean;
  hasWindowsAutopatchLicense: boolean;
  hasCloudPkiLicense: boolean;
  hasEndpointPrivilegeManagementLicense: boolean;
  hasDefenderForEndpointLicense: boolean;
  intuneServicePlans: string[];
  conditionalAccessServicePlans: string[];
  premiumP2ServicePlans: string[];
  windowsDriverUpdateServicePlans: string[];
  windowsRemediationServicePlans: string[];
  windowsAutopatchServicePlans: string[];
  cloudPkiServicePlans: string[];
  endpointPrivilegeManagementServicePlans: string[];
  defenderForEndpointServicePlans: string[];
  allSkus: SubscribedSku[];
}

export interface PermissionCheckResult {
  hasRequiredPermissions: boolean;
  missingPermissions: string[];
  grantedPermissions: string[];
}

export interface PrerequisiteCheckResult {
  organization: OrganizationInfo | null;
  licenses: LicenseCheckResult | null;
  permissions: PermissionCheckResult | null;
  isValid: boolean;
  warnings: string[];
  errors: string[];
  timestamp: Date;
}

export type PrerequisiteCheckStatus = "pending" | "checking" | "success" | "warning" | "error";

export type PrerequisiteValidationStep =
  | "organization"
  | "intuneLicense"
  | "conditionalAccess"
  | "driverUpdates";

export interface PrerequisiteValidationProgress {
  step: PrerequisiteValidationStep;
  status: Exclude<PrerequisiteCheckStatus, "pending">;
}

/**
 * Intune service plan names that indicate Intune licensing
 */
export const INTUNE_SERVICE_PLANS = [
  "INTUNE_A", // Intune Plan 1
  "INTUNE_EDU", // Intune for Education
  "INTUNE_SMBIZ", // Intune for Small Business
  "EMSPREMIUM", // Enterprise Mobility + Security E5
] as const;

/**
 * Premium P2 service plan names required for risk-based Conditional Access
 * Based on IntuneHydrationKit PowerShell module
 */
export const PREMIUM_P2_SERVICE_PLANS = [
  // Azure AD Premium P2 standalone
  "AAD_PREMIUM_P2",

  // Microsoft 365 E5 suites (include Azure AD Premium P2)
  "SPE_E5", // Microsoft 365 E5
  "SPE_E5_GOV", // Microsoft 365 E5 (Gov)
  "M365_E5", // Microsoft 365 E5 (alternate)
  "SPE_E5_USGOV_GCCHIGH", // Microsoft 365 E5 GCC High
  "INFORMATION_PROTECTION_COMPLIANCE", // Microsoft 365 E5 Compliance
  "M365_E5_SUITE_COMPONENTS", // Microsoft 365 E5 Suite

  // Microsoft 365 Education A5 (includes Azure AD Premium P2)
  "M365EDU_A5_FACULTY", // Microsoft 365 A5 for Faculty
  "M365EDU_A5_STUDENT", // Microsoft 365 A5 for Students

  // Enterprise Mobility + Security E5
  "EMSPREMIUM", // Enterprise Mobility + Security E5
  "EMS", // EMS E5 (alternate)

  // Identity & Threat Protection (standalone add-on)
  "IDENTITY_THREAT_PROTECTION", // Microsoft 365 E5 Security
] as const;

/**
 * Conditional Access service plan names (requires Entra ID Premium P1 or higher)
 * CA requires at minimum P1. All P2 plans also include P1.
 */
export const CONDITIONAL_ACCESS_SERVICE_PLANS = [
  // Azure AD Premium P1 standalone
  "AAD_PREMIUM",

  // Azure AD Premium P2 (P2 implies P1)
  "AAD_PREMIUM_P2",

  // Enterprise Mobility + Security E3/E5
  "EMSPREMIUM", // EMS E5
  "EMS", // EMS E3

  // Microsoft 365 E3/E5 suites
  "SPE_E3", // Microsoft 365 E3
  "SPE_E5", // Microsoft 365 E5
  "SPE_E3_GOV", // Microsoft 365 E3 (Gov)
  "SPE_E5_GOV", // Microsoft 365 E5 (Gov)
  "M365_E3", // Microsoft 365 E3 (alternate)
  "M365_E5", // Microsoft 365 E5 (alternate)
  "SPE_E3_USGOV_GCCHIGH", // Microsoft 365 E3 GCC High
  "SPE_E5_USGOV_GCCHIGH", // Microsoft 365 E5 GCC High

  // Microsoft 365 Education A3/A5
  "M365EDU_A3_FACULTY",
  "M365EDU_A3_STUDENT",
  "M365EDU_A5_FACULTY",
  "M365EDU_A5_STUDENT",

  // Microsoft 365 Business Premium
  "SPB",
  "SMB_BUSINESS_PREMIUM",
  "O365_BUSINESS_PREMIUM",

  // Identity & Threat Protection
  "IDENTITY_THREAT_PROTECTION",
] as const;

/**
 * Windows Driver Update service plan names
 * Required for Windows Driver Update profiles
 * Based on IntuneHydrationKit PowerShell module: Test-WindowsDriverUpdateLicense.ps1
 * Reference: https://learn.microsoft.com/en-us/mem/intune/protect/windows-driver-updates-overview
 */
export const WINDOWS_DRIVER_UPDATE_SERVICE_PLANS = [
  // Windows Update for Business Deployment Service
  "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",

  // Windows Enterprise E3/E5
  "WIN10_PRO_ENT_SUB", // Windows 10/11 Enterprise E3
  "WIN10_ENT_A3_GOV", // Windows 10/11 Enterprise E3 (Gov)
  "WIN10_ENT_A5_GOV", // Windows 10/11 Enterprise E5 (Gov)
  "WINE5_GCC_COMPAT", // Windows E5 GCC

  // Windows VDA
  "WIN10_VDA_E3", // Windows Virtual Desktop Access E3
  "WIN10_VDA_E5", // Windows Virtual Desktop Access E5
  "WINDOWS_STORE", // Sometimes bundled with VDA

  // Microsoft 365 E3/E5 (includes Windows Enterprise)
  "SPE_E3", // Microsoft 365 E3
  "SPE_E5", // Microsoft 365 E5
  "SPE_E3_GOV", // Microsoft 365 E3 (Gov)
  "SPE_E5_GOV", // Microsoft 365 E5 (Gov)
  "SPE_E3_RPA1", // Microsoft 365 E3 variant
  "M365_E3", // Microsoft 365 E3 (alternate)
  "M365_E5", // Microsoft 365 E5 (alternate)

  // Microsoft 365 Education A3/A5
  "M365EDU_A3_FACULTY", // Microsoft 365 A3 for Faculty
  "M365EDU_A3_STUDENT", // Microsoft 365 A3 for Students
  "M365EDU_A5_FACULTY", // Microsoft 365 A5 for Faculty
  "M365EDU_A5_STUDENT", // Microsoft 365 A5 for Students
  "SPE_E3_USGOV_GCCHIGH", // Microsoft 365 E3 GCC High
  "SPE_E5_USGOV_GCCHIGH", // Microsoft 365 E5 GCC High

  // Microsoft 365 Business Premium
  "SPB", // Microsoft 365 Business Premium
  "SMB_BUSINESS_PREMIUM", // Microsoft 365 Business Premium (alternate)
  "O365_BUSINESS_PREMIUM", // Microsoft 365 Business Premium (legacy)

  // Windows 365 Enterprise (includes Windows E3 entitlement)
  "CPC_E_2C_4GB_64GB",
  "CPC_E_2C_8GB_128GB",
  "CPC_E_4C_16GB_128GB",
  "CPC_E_4C_16GB_256GB",
  "CPC_E_8C_32GB_128GB",
  "CPC_E_8C_32GB_256GB",
  "CPC_E_8C_32GB_512GB",

  // Intune Suite add-on
  "INTUNE_SUITE",
] as const;

/**
 * Windows Remediations service plan names
 * Required for Intune Remediations (device health scripts): Windows Enterprise E3/E5,
 * Windows Education A3/A5, or Windows VDA E3/E5, standalone or in Microsoft 365.
 * Based on IntuneHydrationKit PowerShell module: Test-WindowsRemediationLicense.ps1
 * Reference: https://learn.microsoft.com/en-us/intune/intune-service/fundamentals/remediations
 */
export const WINDOWS_REMEDIATION_SERVICE_PLANS = [
  // Windows Enterprise E3/E5 (standalone and bundled in Microsoft 365 F3/E3/E5)
  "WIN10_PRO_ENT_SUB",
  "WIN10_ENT_E3",
  "WIN10_ENT_E5",
  "WIN_ENT_E3",
  "WIN_ENT_E5",
  "WIN10_ENT_A3_GOV",
  "WIN10_ENT_A5_GOV",
  "WINE5_GCC_COMPAT",

  // Windows Education A3/A5
  "WIN10_EDU_A3",
  "WIN10_EDU_A5",

  // Windows Virtual Desktop Access (VDA) E3/E5
  "WIN10_VDA_E3",
  "WIN10_VDA_E5",

  // Microsoft 365 E3/E5/F3 (include Windows Enterprise)
  "SPE_E3",
  "SPE_E5",
  "SPE_F1",
  "SPE_E3_GOV",
  "SPE_E5_GOV",
  "SPE_E3_RPA1",
  "SPE_E3_USGOV_GCCHIGH",
  "SPE_E5_USGOV_GCCHIGH",
  "M365_E3",
  "M365_E5",
  "M365_F3",

  // Microsoft 365 Education A3/A5
  "M365EDU_A3_FACULTY",
  "M365EDU_A3_STUDENT",
  "M365EDU_A5_FACULTY",
  "M365EDU_A5_STUDENT",
] as const;

/**
 * Windows Autopatch service plan names
 * Required for Windows feature update profiles and quality update policies: Windows Enterprise E3/E5/F3, Education A3/A5,
 * Windows VDA E3/E5, Microsoft 365 Business Premium, Microsoft 365 E3/E5/F3/A3/A5, or Windows 365 Enterprise.
 * Based on IntuneHydrationKit PowerShell module: Test-WindowsAutopatchLicense.ps1
 * Reference: https://learn.microsoft.com/en-us/intune/device-updates/windows/configure-feature-update-policy
 */
export const WINDOWS_AUTOPATCH_SERVICE_PLANS = [
  // Windows Update for Business Deployment Service (bundled across Autopatch-eligible SKUs)
  "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",

  // Windows Enterprise E3/E5/F3
  "WIN10_PRO_ENT_SUB",
  "WIN10_ENT_A3_GOV",
  "WIN10_ENT_A5_GOV",
  "WINE5_GCC_COMPAT",
  "WIN10_ENT_F3",

  // Windows Business / Microsoft 365 Business Premium
  "WINBIZ",
  "SPB",
  "SMB_BUSINESS_PREMIUM",
  "O365_BUSINESS_PREMIUM",

  // Windows VDA E3/E5
  "WIN10_VDA_E3",
  "WIN10_VDA_E5",

  // Microsoft 365 E3/E5
  "SPE_E3",
  "SPE_E5",
  "SPE_E3_GOV",
  "SPE_E5_GOV",
  "SPE_E3_RPA1",
  "SPE_E3_USGOV_GCCHIGH",
  "SPE_E5_USGOV_GCCHIGH",
  "M365_E3",
  "M365_E5",

  // Microsoft 365 F3
  "SPE_F1",
  "M365_F3",

  // Microsoft 365 Education A3/A5
  "M365EDU_A3_FACULTY",
  "M365EDU_A3_STUDENT",
  "M365EDU_A5_FACULTY",
  "M365EDU_A5_STUDENT",

  // Windows 365 Enterprise (includes Windows Enterprise E3 entitlement)
  "CPC_E_2C_4GB_64GB",
  "CPC_E_2C_8GB_128GB",
  "CPC_E_4C_16GB_128GB",
  "CPC_E_4C_16GB_256GB",
  "CPC_E_8C_32GB_128GB",
  "CPC_E_8C_32GB_256GB",
  "CPC_E_8C_32GB_512GB",
] as const;

/**
 * Microsoft Cloud PKI service plan names.
 * Required for Microsoft Cloud PKI certification authorities and dependent SCEP certificate profiles:
 * Microsoft Cloud PKI add-on or a suite that includes it (such as Microsoft 365 E5).
 * Based on IntuneHydrationKit PowerShell module: Test-HydrationCloudPkiLicense.ps1
 * Reference: https://learn.microsoft.com/en-us/intune/cloud-pki/
 */
export const CLOUD_PKI_SERVICE_PLANS = [
  "CLOUD_PKI",
] as const;

/**
 * Endpoint Privilege Management service plan names
 * Required for Endpoint Privilege Management (EPM) policies: the EPM add-on or Microsoft Intune Suite.
 * Based on IntuneHydrationKit PowerShell module: Test-EndpointPrivilegeManagementLicense.ps1
 * Reference: https://learn.microsoft.com/entra/identity/users/licensing-service-plan-reference
 */
export const ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS = [
  "Intune-EPM",
] as const;

/**
 * Endpoint Privilege Management SKU part numbers
 * Microsoft 365 E5 and Microsoft Intune Suite SKUs that qualify when they carry active provisioned
 * service plans and do not have an unprovisioned Intune-EPM plan on the same SKU.
 * Based on IntuneHydrationKit PowerShell module: Test-EndpointPrivilegeManagementLicense.ps1
 */
export const ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS = [
  "Microsoft_Intune_Suite",
  "SPE_E5",
  "SPE_E5_NOPSTNCONF",
  "SPE_E5_CALLINGMINUTES",
  "Microsoft_365_E5",
  "Microsoft_365_E5_(no_Teams)",
  "Microsoft_365_E5_without_Audio_Conferencing",
] as const;

/**
 * Microsoft Defender for Endpoint service plan names
 * Required for the Microsoft Defender for Endpoint security baseline.
 * - WINDEFATP: Defender for Endpoint Plan 2 (standalone, Windows E5, Microsoft 365 E5/A5/G5, Defender Suite)
 * - MDE_LITE: Defender for Endpoint Plan 1 (standalone, Microsoft 365 E3/A3/G3)
 * - MDE_SMB: Microsoft Defender for Business (standalone, Microsoft 365 Business Premium)
 * Based on IntuneHydrationKit PowerShell module: Test-DefenderForEndpointLicense.ps1
 * Reference: https://learn.microsoft.com/entra/identity/users/licensing-service-plan-reference
 */
export const DEFENDER_FOR_ENDPOINT_SERVICE_PLANS = [
  "WINDEFATP",
  "MDE_LITE",
  "MDE_SMB",
] as const;

/**
 * Required Microsoft Graph API permission scopes
 */
export const REQUIRED_GRAPH_SCOPES = [
  "DeviceManagementConfiguration.ReadWrite.All",
  "DeviceManagementServiceConfig.ReadWrite.All",
  "DeviceManagementManagedDevices.ReadWrite.All",
  "DeviceManagementScripts.ReadWrite.All",
  "DeviceManagementApps.ReadWrite.All",
  "Group.ReadWrite.All",
  "Policy.Read.All",
  "Policy.ReadWrite.ConditionalAccess",
  "Application.Read.All",
  "Directory.ReadWrite.All",
  "LicenseAssignment.Read.All",
  "Organization.Read.All",
] as const;

/**
 * Additional Microsoft Graph API scope required only for Cloud PKI certification authority operations.
 * Kept outside REQUIRED_GRAPH_SCOPES so sessions that do not deploy Cloud PKI do not need its consent,
 * matching Get-HydrationGraphScopes in the PowerShell module.
 */
export const CLOUD_PKI_GRAPH_SCOPES = [
  "DeviceManagementCloudCA.ReadWrite.All",
] as const;
