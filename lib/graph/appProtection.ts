/**
 * Microsoft Graph API operations for App Protection Policies (MAM)
 */

import { GraphClient } from "./client";
import { AppProtectionPolicy, TenantAppProtectionPolicy } from "@/types/graph";
import { DEFAULT_SCOPE_TAG_IDS } from "./endpoints";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";

export type AppProtectionPlatform = "iOS" | "android";

/**
 * Graph collection endpoint for each App Protection platform.
 */
export const APP_PROTECTION_PLATFORM_ENDPOINTS: Record<AppProtectionPlatform, string> = {
  iOS: "/deviceAppManagement/iosManagedAppProtections",
  android: "/deviceAppManagement/androidManagedAppProtections",
};

const COMMON_CREATE_FIELDS = new Set([
  "@odata.type",
  "displayName",
  "description",
  "roleScopeTagIds",
  "periodOfflineBeforeAccessCheck",
  "periodOnlineBeforeAccessCheck",
  "allowedInboundDataTransferSources",
  "allowedOutboundDataTransferDestinations",
  "organizationalCredentialsRequired",
  "allowedOutboundClipboardSharingLevel",
  "dataBackupBlocked",
  "deviceComplianceRequired",
  "managedBrowserToOpenLinksRequired",
  "saveAsBlocked",
  "periodOfflineBeforeWipeIsEnforced",
  "pinRequired",
  "maximumPinRetries",
  "simplePinBlocked",
  "minimumPinLength",
  "pinCharacterSet",
  "periodBeforePinReset",
  "allowedDataStorageLocations",
  "contactSyncBlocked",
  "printBlocked",
  "fingerprintBlocked",
  "disableAppPinIfDevicePinIsSet",
  "maximumRequiredOsVersion",
  "maximumWarningOsVersion",
  "maximumWipeOsVersion",
  "minimumRequiredOsVersion",
  "minimumWarningOsVersion",
  "minimumRequiredAppVersion",
  "minimumWarningAppVersion",
  "minimumWipeOsVersion",
  "minimumWipeAppVersion",
  "appActionIfDeviceComplianceRequired",
  "appActionIfMaximumPinRetriesExceeded",
  "pinRequiredInsteadOfBiometricTimeout",
  "allowedOutboundClipboardSharingExceptionLength",
  "notificationRestriction",
  "previousPinBlockCount",
  "managedBrowser",
  "maximumAllowedDeviceThreatLevel",
  "mobileThreatDefenseRemediationAction",
  "blockDataIngestionIntoOrganizationDocuments",
  "allowedDataIngestionLocations",
  "appActionIfUnableToAuthenticateUser",
  "dialerRestrictionLevel",
  "gracePeriodToBlockAppsDuringOffClockHours",
  "appGroupType",
  "appActionIfAccountIsClockedOut",
  "minimumRequiredCompanyPortalVersion",
  "minimumWarningCompanyPortalVersion",
  "minimumWipeCompanyPortalVersion",
  "blockAfterCompanyPortalUpdateDeferralInDays",
  "warnAfterCompanyPortalUpdateDeferralInDays",
  "wipeAfterCompanyPortalUpdateDeferralInDays",
  "protectedMessagingRedirectAppType",
  "purviewContentEvaluationRequired",
]);

const ANDROID_CREATE_FIELDS = new Set([
  ...COMMON_CREATE_FIELDS,
  "screenCaptureBlocked",
  "disableAppEncryptionIfDeviceEncryptionIsEnabled",
  "encryptAppData",
  "minimumRequiredPatchVersion",
  "minimumWarningPatchVersion",
  "minimumWipePatchVersion",
  "allowedAndroidDeviceManufacturers",
  "appActionIfAndroidDeviceManufacturerNotAllowed",
  "requiredAndroidSafetyNetDeviceAttestationType",
  "appActionIfAndroidSafetyNetDeviceAttestationFailed",
  "requiredAndroidSafetyNetAppsVerificationType",
  "appActionIfAndroidSafetyNetAppsVerificationFailed",
  "customBrowserPackageId",
  "customBrowserDisplayName",
  "keyboardsRestricted",
  "approvedKeyboards",
  "allowedAndroidDeviceModels",
  "appActionIfAndroidDeviceModelNotAllowed",
  "customDialerAppPackageId",
  "customDialerAppDisplayName",
  "biometricAuthenticationBlocked",
  "fingerprintAndBiometricEnabled",
  "requiredAndroidSafetyNetEvaluationType",
  "deviceLockRequired",
  "appActionIfDeviceLockNotSet",
  "connectToVpnOnLaunch",
  "appActionIfDevicePasscodeComplexityLessThanLow",
  "appActionIfDevicePasscodeComplexityLessThanMedium",
  "appActionIfDevicePasscodeComplexityLessThanHigh",
  "requireClass3Biometrics",
  "requirePinAfterBiometricChange",
  "exemptedAppPackages",
  "appActionIfSamsungKnoxAttestationRequired",
  "appActionIfDeveloperOptionsEnabled",
  "messagingRedirectAppDisplayName",
  "messagingRedirectAppPackageId",
]);

const IOS_CREATE_FIELDS = new Set([
  ...COMMON_CREATE_FIELDS,
  "appDataEncryptionType",
  "minimumRequiredSdkVersion",
  "faceIdBlocked",
  "minimumWipeSdkVersion",
  "allowedIosDeviceModels",
  "appActionIfIosDeviceModelNotAllowed",
  "thirdPartyKeyboardsBlocked",
  "filterOpenInToOnlyManagedApps",
  "disableProtectionOfManagedOutboundOpenInData",
  "protectInboundDataFromUnknownSources",
  "customBrowserProtocol",
  "customDialerAppProtocol",
  "managedUniversalLinks",
  "exemptedUniversalLinks",
  "minimumWarningSdkVersion",
  "exemptedAppProtocols",
  "genmojiConfigurationState",
  "screenCaptureConfigurationState",
  "writingToolsConfigurationState",
  "allowWidgetContentSync",
  "messagingRedirectAppUrlScheme",
]);

/**
 * Template properties that Graph does not accept on create (read-only values, relationships,
 * and actions from an export). A template property that is not here and not in a create list
 * fails `__tests__/unit/graph/appProtectionCreateFields.test.ts`, so a new setting in a
 * template cannot be left out of the created policy without notice.
 */
export const EXPORT_ONLY_FIELDS = new Set([
  "id",
  "version",
  "createdDateTime",
  "lastModifiedDateTime",
  "isAssigned",
  "deployedAppCount",
  "apps",
  "assignments",
  "targetedAppManagementLevels",
  "mobileThreatDefensePartnerPriority",
]);

const EMPTY_STRING_OPTIONAL_FIELDS = new Set([
  "allowedAndroidDeviceManufacturers",
  "allowedIosDeviceModels",
  "customBrowserProtocol",
  "customBrowserPackageId",
  "customBrowserDisplayName",
  "customDialerAppProtocol",
  "customDialerAppPackageId",
  "customDialerAppDisplayName",
  "messagingRedirectAppDisplayName",
  "messagingRedirectAppPackageId",
  "messagingRedirectAppUrlScheme",
]);

const EMPTY_ARRAY_OPTIONAL_FIELDS = new Set([
  "allowedAndroidDeviceModels",
  "approvedKeyboards",
  "exemptedAppPackages",
]);

const PLACEHOLDER_VERSION_VALUES = new Set(["0000-00-00"]);

/**
 * Get all iOS app protection policies
 */
async function getiOSAppProtectionPolicies(
  client: GraphClient
): Promise<TenantAppProtectionPolicy[]> {
  return client.getCollection<TenantAppProtectionPolicy>(
    "/deviceAppManagement/iosManagedAppProtections?$select=id,displayName,description"
  );
}

/**
 * Get all Android app protection policies
 */
async function getAndroidAppProtectionPolicies(
  client: GraphClient
): Promise<TenantAppProtectionPolicy[]> {
  return client.getCollection<TenantAppProtectionPolicy>(
    "/deviceAppManagement/androidManagedAppProtections?$select=id,displayName,description"
  );
}

/**
 * Get all app protection policies (iOS and Android)
 * Tags each policy with _platform property for delete operations
 */
export async function getAllAppProtectionPolicies(
  client: GraphClient
): Promise<TenantAppProtectionPolicy[]> {
  const [iosPolicies, androidPolicies] = await Promise.all([
    getiOSAppProtectionPolicies(client),
    getAndroidAppProtectionPolicies(client),
  ]);

  // Tag each policy with its platform (Graph API collection responses don't include @odata.type reliably)
  const taggedIosPolicies = iosPolicies.map(p => ({ ...p, _platform: "iOS" as const }));
  const taggedAndroidPolicies = androidPolicies.map(p => ({ ...p, _platform: "android" as const }));

  return [...taggedIosPolicies, ...taggedAndroidPolicies];
}

export function getAllowedCreateFields(platform: AppProtectionPlatform): Set<string> {
  return platform === "iOS" ? IOS_CREATE_FIELDS : ANDROID_CREATE_FIELDS;
}

function cleanNestedValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cleanNestedValue(item));
  }

  if (value && typeof value === "object") {
    const cleaned: Record<string, unknown> = {};

    for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      if (/@odata\./.test(nestedKey) && nestedKey !== "@odata.type") {
        continue;
      }

      if (nestedKey.startsWith("#")) {
        continue;
      }

      if (nestedValue === undefined) {
        continue;
      }

      cleaned[nestedKey] = cleanNestedValue(nestedValue);
    }

    return cleaned;
  }

  return value;
}

function normalizeAppProtectionPolicyForCreate(
  policy: AppProtectionPolicy
): AppProtectionPolicy {
  const platform: AppProtectionPlatform =
    policy["@odata.type"] === "#microsoft.graph.iosManagedAppProtection" ? "iOS" : "android";
  const allowedFields = getAllowedCreateFields(platform);
  const normalized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(policy)) {
    if (!allowedFields.has(key)) {
      continue;
    }

    if (value === null || value === undefined) {
      continue;
    }

    if (EMPTY_STRING_OPTIONAL_FIELDS.has(key) && value === "") {
      continue;
    }

    if (EMPTY_ARRAY_OPTIONAL_FIELDS.has(key) && Array.isArray(value) && value.length === 0) {
      continue;
    }

    if (
      typeof value === "string" &&
      PLACEHOLDER_VERSION_VALUES.has(value) &&
      (key === "minimumRequiredPatchVersion" ||
        key === "minimumWarningPatchVersion" ||
        key === "minimumWipePatchVersion")
    ) {
      continue;
    }

    normalized[key] = cleanNestedValue(value);
  }

  normalized.description = addHydrationMarker(
    typeof normalized.description === "string" ? normalized.description : policy.description
  );
  if ("roleScopeTagIds" in normalized) {
    normalized.roleScopeTagIds = [...DEFAULT_SCOPE_TAG_IDS];
  }

  return normalized as AppProtectionPolicy;
}

/**
 * Create an app protection policy (auto-detects platform from @odata.type).
 * Unknown-outcome recovery (5xx/network errors) is handled by GraphClient.postCreate.
 */
export async function createAppProtectionPolicy(
  client: GraphClient,
  policy: AppProtectionPolicy
): Promise<AppProtectionPolicy> {
  const platform: AppProtectionPlatform =
    policy["@odata.type"] === "#microsoft.graph.iosManagedAppProtection" ? "iOS" : "android";
  const policyBody = normalizeAppProtectionPolicyForCreate(policy);
  const created = await client.post<AppProtectionPolicy>(
    APP_PROTECTION_PLATFORM_ENDPOINTS[platform],
    policyBody
  );
  return created["@odata.type"]
    ? created
    : { ...created, "@odata.type": policyBody["@odata.type"] };
}

