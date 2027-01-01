/**
 * Microsoft Graph API operations for Enrollment Profiles
 * Handles Autopilot Deployment Profiles, Enrollment Status Page (ESP),
 * Device Preparation profiles (Settings Catalog-based), and Apple ADE profiles
 */

import { GraphClient } from "./client";
import { HYDRATION_MARKER, IMPORT_PREFIX, hasHydrationMarker, isRunVisibleName, namesMatch } from "@/lib/utils/hydrationMarker";

const AUTOPILOT_PATH = "/deviceManagement/windowsAutopilotDeploymentProfiles";
const ESP_PATH = "/deviceManagement/deviceEnrollmentConfigurations";
const CONFIG_POLICIES_PATH = "/deviceManagement/configurationPolicies";
const DEP_ONBOARDING_PATH = "/deviceManagement/depOnboardingSettings";

export const DEP_IOS_ODATA_TYPE = "#microsoft.graph.depIOSEnrollmentProfile";
export const DEP_MACOS_ODATA_TYPE = "#microsoft.graph.depMacOSEnrollmentProfile";
/** Skip reason of Import-HydrationDepEnrollmentProfile when the tenant has no ABM token. */
export const NO_DEP_TOKEN_SKIP_REASON = "No DEP token configured";
export const NO_DEP_TOKEN_STATUS_MESSAGE =
  "Skipped: Apple ADE enrollment profiles - No Apple Business Manager (DEP) token configured";

function normalizeEnrollmentDisplayName(displayName: string | undefined | null): string {
  return String(displayName || "")
    .replace(/^\[IHD\]\s*-\s*/i, IMPORT_PREFIX)
    .trim()
    .toLowerCase();
}

/** True when a tenant enrollment object name is this name (exact in strict prefix mode). */
function isEnrollmentName(tenantName: string | undefined | null, name: string): boolean {
  return namesMatch(tenantName, name, (a, b) => normalizeEnrollmentDisplayName(a) === normalizeEnrollmentDisplayName(b));
}

function addEnrollmentHydrationMarker(description: string | undefined | null): string {
  const desc = String(description || "");
  if (hasHydrationMarker(desc)) {
    return desc;
  }
  return desc ? `${desc} ${HYDRATION_MARKER}` : HYDRATION_MARKER;
}

/**
 * Autopilot Deployment Profile interface
 */
export interface AutopilotDeploymentProfile {
  id?: string;
  "@odata.type": "#microsoft.graph.azureADWindowsAutopilotDeploymentProfile" | "#microsoft.graph.activeDirectoryWindowsAutopilotDeploymentProfile";
  displayName: string;
  description?: string;
  deviceType?: string;
  deviceNameTemplate?: string;
  language?: string;
  locale?: string;
  enableWhiteGlove?: boolean;
  preprovisioningAllowed?: boolean;
  extractHardwareHash?: boolean;
  hardwareHashExtractionEnabled?: boolean;
  hybridAzureADJoinSkipConnectivityCheck?: boolean;
  outOfBoxExperienceSettings?: {
    hidePrivacySettings?: boolean;
    hideEULA?: boolean;
    userType?: string;
    deviceUsageType?: string;
    skipKeyboardSelectionPage?: boolean;
    hideEscapeLink?: boolean;
  };
  outOfBoxExperienceSetting?: {
    deviceUsageType?: string;
    escapeLinkHidden?: boolean;
    privacySettingsHidden?: boolean;
    eulaHidden?: boolean;
    userType?: string;
    keyboardSelectionPageSkipped?: boolean;
  };
  roleScopeTagIds?: string[];
}

/**
 * Enrollment Status Page (ESP) Configuration interface
 */
export interface EnrollmentStatusPageConfiguration {
  id?: string;
  "@odata.type": "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration";
  displayName: string;
  description?: string;
  showInstallationProgress?: boolean;
  blockDeviceSetupRetryByUser?: boolean;
  allowDeviceResetOnInstallFailure?: boolean;
  allowLogCollectionOnInstallFailure?: boolean;
  customErrorMessage?: string;
  installProgressTimeoutInMinutes?: number;
  allowDeviceUseOnInstallFailure?: boolean;
  allowNonBlockingAppInstallation?: boolean;
  selectedMobileAppIds?: string[];
  trackInstallProgressForAutopilotOnly?: boolean;
  disableUserStatusTrackingAfterFirstUser?: boolean;
  priority?: number;
}

/**
 * Windows Autopilot device preparation profile.
 */
export interface DevicePreparationProfile {
  id?: string;
  name: string;
  description: string;
  settings: Array<Record<string, unknown>>;
  roleScopeTagIds: string[];
  platforms: string;
  technologies: string;
  templateReference: {
    templateId: string;
  };
  [key: string]: unknown;
}

/**
 * Apple Automated Device Enrollment (ADE/DEP) profile for iOS/iPadOS or macOS.
 * Tokens stay in Apple Business Manager; templates never store them.
 */
export interface DepEnrollmentProfile {
  id?: string;
  "@odata.type": typeof DEP_IOS_ODATA_TYPE | typeof DEP_MACOS_ODATA_TYPE;
  displayName: string;
  description?: string;
  [key: string]: unknown;
}

/** Apple Business Manager enrollment token. Only the Graph id is kept. */
export interface DepOnboardingSetting {
  id: string;
}

/**
 * Union type for all enrollment profile types
 */
export type EnrollmentProfile =
  | AutopilotDeploymentProfile
  | EnrollmentStatusPageConfiguration
  | DevicePreparationProfile
  | DepEnrollmentProfile;

export interface DevicePreparationPolicySummary {
  id: string;
  name: string;
  description?: string;
}

async function getAllAutopilotProfiles(
  client: GraphClient
): Promise<AutopilotDeploymentProfile[]> {
  const profiles = await client.getCollection<AutopilotDeploymentProfile>(AUTOPILOT_PATH);
  return profiles.filter((profile) => isRunVisibleName(profile.displayName));
}

async function getAutopilotProfileByName(
  client: GraphClient,
  displayName: string
): Promise<AutopilotDeploymentProfile | null> {
  const profiles = await getAllAutopilotProfiles(client);
  return profiles.find((p) => isEnrollmentName(p.displayName, displayName)) || null;
}

async function autopilotProfileExists(
  client: GraphClient,
  displayName: string
): Promise<boolean> {
  const profile = await getAutopilotProfileByName(client, displayName);
  return profile !== null;
}

function cleanAutopilotProfile(profile: AutopilotDeploymentProfile): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...structuredClone(profile) };

  delete cleaned.id;
  cleaned.description = addEnrollmentHydrationMarker(profile.description);

  // Graph API doesn't accept "os-default" for language/locale
  if (cleaned.language === "os-default") delete cleaned.language;
  if (cleaned.locale === "os-default") delete cleaned.locale;

  return cleaned;
}

/**
 * Graph answers 400 BadRequest, with no detail, to an Autopilot deployment profile whose
 * displayName or description has a hyphen. Fail with the reason before the request.
 */
function assertNoHyphen(body: Record<string, unknown>): void {
  for (const field of ["displayName", "description"] as const) {
    const value = String(body[field] ?? "");
    if (value.includes("-")) {
      throw new Error(
        `Autopilot deployment profile ${field} "${value}" contains a hyphen (-). Graph rejects it with 400 BadRequest. Remove the hyphen from the import prefix or the template.`
      );
    }
  }
}

async function createAutopilotProfile(
  client: GraphClient,
  profile: AutopilotDeploymentProfile
): Promise<AutopilotDeploymentProfile> {
  const body = cleanAutopilotProfile(profile);
  assertNoHyphen(body);
  return client.post<AutopilotDeploymentProfile>(AUTOPILOT_PATH, body);
}

async function getAllEnrollmentConfigurations(
  client: GraphClient
): Promise<EnrollmentStatusPageConfiguration[]> {
  const configs = await client.getCollection<EnrollmentStatusPageConfiguration>(ESP_PATH);
  return configs.filter(
    (c) =>
      c["@odata.type"] === "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration" &&
      isRunVisibleName(c.displayName)
  );
}

async function getESPConfigurationByName(
  client: GraphClient,
  displayName: string
): Promise<EnrollmentStatusPageConfiguration | null> {
  const configs = await getAllEnrollmentConfigurations(client);
  return configs.find((c) => isEnrollmentName(c.displayName, displayName)) || null;
}

async function espConfigurationExists(
  client: GraphClient,
  displayName: string
): Promise<boolean> {
  const config = await getESPConfigurationByName(client, displayName);
  return config !== null;
}

async function createESPConfiguration(
  client: GraphClient,
  config: EnrollmentStatusPageConfiguration
): Promise<EnrollmentStatusPageConfiguration> {
  const configBody = structuredClone(config) as EnrollmentStatusPageConfiguration;
  delete configBody.id;
  configBody.description = addEnrollmentHydrationMarker(configBody.description);

  return client.post<EnrollmentStatusPageConfiguration>(ESP_PATH, configBody);
}

export function isDepEnrollmentProfile(profile: EnrollmentProfile): profile is DepEnrollmentProfile {
  const odataType = profile["@odata.type"];
  return odataType === DEP_IOS_ODATA_TYPE || odataType === DEP_MACOS_ODATA_TYPE;
}

export function getEnrollmentProfileType(
  profile: EnrollmentProfile
): "autopilot" | "esp" | "devicePreparation" | "depIos" | "depMacos" {
  if (profile["@odata.type"] === DEP_IOS_ODATA_TYPE) {
    return "depIos";
  }
  if (profile["@odata.type"] === DEP_MACOS_ODATA_TYPE) {
    return "depMacos";
  }
  if (profile["@odata.type"] === "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration") {
    return "esp";
  }
  if ("technologies" in profile && (profile as DevicePreparationProfile).technologies === "enrollment") {
    return "devicePreparation";
  }
  return "autopilot";
}

function depEnrollmentProfilesPath(tokenId: string): string {
  return `${DEP_ONBOARDING_PATH}/${tokenId}/enrollmentProfiles`;
}

/**
 * List Apple Business Manager enrollment tokens. Only ids are returned so token
 * material is never kept on the run context or written to templates.
 */
export async function listDepOnboardingSettings(client: GraphClient): Promise<DepOnboardingSetting[]> {
  const settings = await client.getCollection<{ id?: string }>(DEP_ONBOARDING_PATH);
  return settings.filter((setting): setting is DepOnboardingSetting => Boolean(setting.id)).map((setting) => ({ id: setting.id }));
}

async function listDepEnrollmentProfiles(
  client: GraphClient,
  tokenId: string
): Promise<DepEnrollmentProfile[]> {
  const profiles = await client.getCollection<DepEnrollmentProfile>(depEnrollmentProfilesPath(tokenId));
  return profiles.filter((profile) => isRunVisibleName(profile.displayName));
}

async function listAllDepEnrollmentProfiles(
  client: GraphClient,
  tokens: DepOnboardingSetting[]
): Promise<Array<DepEnrollmentProfile & { tokenId: string }>> {
  const profiles: Array<DepEnrollmentProfile & { tokenId: string }> = [];
  for (const token of tokens) {
    const tokenProfiles = await listDepEnrollmentProfiles(client, token.id);
    for (const profile of tokenProfiles) {
      profiles.push({ ...profile, tokenId: token.id });
    }
  }
  return profiles;
}

function matchingDepProfiles(
  profiles: Array<DepEnrollmentProfile & { tokenId: string }>,
  displayName: string,
  odataType: string,
  requireExactType = false
): Array<DepEnrollmentProfile & { tokenId: string }> {
  return profiles.filter((profile) => {
    const typeMatches = requireExactType
      ? profile["@odata.type"] === odataType
      : !profile["@odata.type"] || profile["@odata.type"] === odataType;
    return typeMatches && isEnrollmentName(profile.displayName, displayName);
  });
}

async function depEnrollmentProfileExists(
  client: GraphClient,
  profile: DepEnrollmentProfile,
  tokens: DepOnboardingSetting[]
): Promise<boolean> {
  if (tokens.length === 0) return false;
  const matches = matchingDepProfiles(
    await listAllDepEnrollmentProfiles(client, tokens),
    profile.displayName,
    profile["@odata.type"]
  );
  return matches.length > 0;
}

function cleanDepEnrollmentProfile(profile: DepEnrollmentProfile): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...structuredClone(profile) };
  delete cleaned.id;
  delete cleaned.tokenId;
  cleaned.description = addEnrollmentHydrationMarker(profile.description);
  return cleaned;
}

async function createDepEnrollmentProfile(
  client: GraphClient,
  profile: DepEnrollmentProfile,
  tokenId: string
): Promise<DepEnrollmentProfile> {
  return client.post<DepEnrollmentProfile>(depEnrollmentProfilesPath(tokenId), cleanDepEnrollmentProfile(profile));
}

// ---------------------------------------------------------------------------
// Device Preparation Profiles (Settings Catalog-based)
// ---------------------------------------------------------------------------

async function devicePreparationExists(
  client: GraphClient,
  name: string
): Promise<boolean> {
  const policy = await findDevicePreparationPolicyByName(client, name);
  return policy !== null;
}

async function createDevicePreparationProfile(
  client: GraphClient,
  profile: DevicePreparationProfile
): Promise<DevicePreparationProfile> {
  const payload = { ...profile };
  delete payload.id;
  delete (payload as Record<string, unknown>).displayName; // Settings Catalog uses `name`, not `displayName`
  payload.description = addEnrollmentHydrationMarker(payload.description);

  return client.post<DevicePreparationProfile>(CONFIG_POLICIES_PATH, payload);
}

export async function findDevicePreparationPolicyByName(
  client: GraphClient,
  name: string
): Promise<DevicePreparationPolicySummary | null> {
  // Let read errors propagate so callers do not create a duplicate when the tenant cannot be read.
  const policies = await client.getCollection<DevicePreparationPolicySummary>(
    `${CONFIG_POLICIES_PATH}?$select=id,name,description`
  );
  return policies.find((policy) => isRunVisibleName(policy.name) && isEnrollmentName(policy.name, name)) || null;
}

/**
 * Get the display name from any enrollment profile type.
 */
export function getEnrollmentProfileName(profile: EnrollmentProfile): string {
  if ("displayName" in profile && profile.displayName) {
    return String(profile.displayName);
  }
  if ("name" in profile && profile.name) {
    return String(profile.name);
  }
  return "";
}

export async function createEnrollmentProfile(
  client: GraphClient,
  profile: EnrollmentProfile,
  depTokenId?: string
): Promise<EnrollmentProfile> {
  switch (getEnrollmentProfileType(profile)) {
    case "esp":
      return createESPConfiguration(client, profile as EnrollmentStatusPageConfiguration);
    case "devicePreparation":
      return createDevicePreparationProfile(client, profile as DevicePreparationProfile);
    case "depIos":
    case "depMacos":
      if (!depTokenId) {
        throw new Error("Apple ADE enrollment profiles need an Apple Business Manager enrollment token id.");
      }
      return createDepEnrollmentProfile(client, profile as DepEnrollmentProfile, depTokenId);
    case "autopilot":
      return createAutopilotProfile(client, profile as AutopilotDeploymentProfile);
  }
}

export async function enrollmentProfileExists(
  client: GraphClient,
  profile: EnrollmentProfile,
  depTokens: DepOnboardingSetting[] = []
): Promise<boolean> {
  switch (getEnrollmentProfileType(profile)) {
    case "esp":
      return espConfigurationExists(client, (profile as EnrollmentStatusPageConfiguration).displayName);
    case "devicePreparation":
      return devicePreparationExists(client, (profile as DevicePreparationProfile).name);
    case "depIos":
    case "depMacos":
      return depEnrollmentProfileExists(client, profile as DepEnrollmentProfile, depTokens);
    case "autopilot":
      return autopilotProfileExists(client, (profile as AutopilotDeploymentProfile).displayName);
  }
}

/**
 * Tenant enrollment object that matches a delete task, with its endpoints.
 */
export interface EnrollmentDeleteCandidate {
  id: string;
  name: string;
  description?: string;
  label: string;
  basePath: string;
  /** ADE profiles are assigned in Apple Business Manager, not through Graph assignments. */
  hasAssignments?: boolean;
}

/** Enrollment object type, as getEnrollmentProfileType returns it. */
export type EnrollmentProfileType = ReturnType<typeof getEnrollmentProfileType>;

async function findAutopilotForDelete(client: GraphClient, name: string): Promise<EnrollmentDeleteCandidate | null> {
  const autopilot = (await getAllAutopilotProfiles(client)).find(
    (profile) => profile.id && isEnrollmentName(profile.displayName, name)
  );
  if (!autopilot?.id) return null;
  return {
    id: autopilot.id,
    name: autopilot.displayName,
    ...(autopilot.description !== undefined ? { description: autopilot.description } : {}),
    label: "Autopilot profile",
    basePath: AUTOPILOT_PATH,
  };
}

async function findEspForDelete(client: GraphClient, name: string): Promise<EnrollmentDeleteCandidate | null> {
  const esp = (await getAllEnrollmentConfigurations(client)).find(
    (config) => config.id && isEnrollmentName(config.displayName, name)
  );
  if (!esp?.id) return null;
  return {
    id: esp.id,
    name: esp.displayName,
    ...(esp.description !== undefined ? { description: esp.description } : {}),
    label: "Enrollment Status Page",
    basePath: ESP_PATH,
  };
}

async function findDevicePreparationForDelete(
  client: GraphClient,
  name: string
): Promise<EnrollmentDeleteCandidate | null> {
  // Device Preparation policies are Settings Catalog policies, so only policies with
  // the "enrollment" technology can match.
  const devicePreparation = (
    await client.getCollection<DevicePreparationPolicySummary & { technologies?: string }>(
      `${CONFIG_POLICIES_PATH}?$select=id,name,description,technologies`
    )
  ).find(
    (policy) =>
      policy.technologies?.toLowerCase().includes("enrollment") &&
      isRunVisibleName(policy.name) &&
      isEnrollmentName(policy.name, name)
  );
  if (!devicePreparation?.id) return null;
  return {
    id: devicePreparation.id,
    name: devicePreparation.name,
    ...(devicePreparation.description !== undefined
      ? { description: devicePreparation.description }
      : {}),
    label: "Device Preparation policy",
    basePath: CONFIG_POLICIES_PATH,
  };
}

async function findDepForDelete(
  client: GraphClient,
  name: string,
  odataType: typeof DEP_IOS_ODATA_TYPE | typeof DEP_MACOS_ODATA_TYPE,
  tokens?: DepOnboardingSetting[]
): Promise<EnrollmentDeleteCandidate | null> {
  const depTokens = tokens ?? (await listDepOnboardingSettings(client));
  if (depTokens.length === 0) return null;

  const matches = matchingDepProfiles(
    await listAllDepEnrollmentProfiles(client, depTokens),
    name,
    odataType,
    true
  ).filter((profile) => profile.id);
  if (matches.length > 1) {
    throw new Error(`"${name}" matches more than one Apple ADE enrollment profile`);
  }
  const match = matches[0];
  if (!match?.id) return null;
  return {
    id: match.id,
    name: match.displayName,
    ...(match.description !== undefined ? { description: match.description } : {}),
    label: odataType === DEP_IOS_ODATA_TYPE ? "iOS/iPadOS ADE enrollment profile" : "macOS ADE enrollment profile",
    basePath: depEnrollmentProfilesPath(match.tokenId),
    hasAssignments: false,
  };
}

const ENROLLMENT_DELETE_FINDERS: Record<
  EnrollmentProfileType,
  (client: GraphClient, name: string, tokens?: DepOnboardingSetting[]) => Promise<EnrollmentDeleteCandidate | null>
> = {
  autopilot: (client, name) => findAutopilotForDelete(client, name),
  esp: (client, name) => findEspForDelete(client, name),
  devicePreparation: (client, name) => findDevicePreparationForDelete(client, name),
  depIos: (client, name, tokens) => findDepForDelete(client, name, DEP_IOS_ODATA_TYPE, tokens),
  depMacos: (client, name, tokens) => findDepForDelete(client, name, DEP_MACOS_ODATA_TYPE, tokens),
};

/**
 * Find the enrollment object (Autopilot profile, ESP, Device Preparation policy,
 * or Apple ADE profile) that a delete task names. Read errors are not caught, so
 * the caller does not delete an object when it cannot read the tenant.
 *
 * With a profile type (from the task's template), only that collection is searched,
 * so an object of another type with the same name cannot be selected. Without one,
 * every collection is searched and a name that matches in more than one of
 * them is an error: the caller must not guess which object to delete.
 */
export async function findEnrollmentProfileForDelete(
  client: GraphClient,
  name: string,
  profileType?: EnrollmentProfileType,
  depTokens?: DepOnboardingSetting[]
): Promise<EnrollmentDeleteCandidate | null> {
  if (profileType) {
    return ENROLLMENT_DELETE_FINDERS[profileType](client, name, depTokens);
  }

  const matches: EnrollmentDeleteCandidate[] = [];
  for (const find of Object.values(ENROLLMENT_DELETE_FINDERS)) {
    const match = await find(client, name, depTokens);
    if (match) matches.push(match);
  }
  if (matches.length > 1) {
    throw new Error(
      `"${name}" matches more than one enrollment object (${matches.map((match) => match.label).join(", ")})`
    );
  }
  return matches[0] ?? null;
}
