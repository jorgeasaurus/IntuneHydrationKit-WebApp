/**
 * Policy Creators
 * Pure payload builders and Graph API create functions for Intune policy types
 */

import { GraphClient } from "@/lib/graph/client";
import { addHydrationMarker, isRunVisibleName, namesMatch } from "@/lib/utils/hydrationMarker";
import { cleanSettingsCatalogPolicy, cleanPolicyRecursively } from "./cleaners";
import { containsSecretPlaceholders } from "./utils";

const CIS_METADATA_KEYS = ["_cisCategory", "_cisSubcategory", "_cisFilePath"] as const;

/**
 * Remove CIS-specific metadata fields from a policy object.
 */
function removeCISMetadata(policy: Record<string, unknown>): void {
  for (const key of CIS_METADATA_KEYS) {
    delete policy[key];
  }
}

/**
 * V1 APIs use `displayName`; ensure it's set from `name` if missing, then remove `name`.
 */
function normalizeToDisplayName(policy: Record<string, unknown>): void {
  if (!policy.displayName && policy.name) {
    policy.displayName = policy.name;
  }
  delete policy.name;
}

/**
 * Settings Catalog APIs use `name`; ensure it's set from `displayName` if missing.
 */
function normalizeToName(policy: Record<string, unknown>): void {
  if (policy.displayName && !policy.name) {
    policy.name = policy.displayName;
  }
}

function normalizeGroupPolicyDefinitionValues(policy: Record<string, unknown>): void {
  const definitionValues = policy.definitionValues;
  if (!definitionValues) {
    return;
  }

  const normalizedDefinitionValues = Array.isArray(definitionValues)
    ? definitionValues
    : [definitionValues];

  policy.definitionValues = normalizedDefinitionValues.map((definitionValue) => {
    if (!definitionValue || typeof definitionValue !== "object") {
      return definitionValue;
    }

    const normalizedDefinitionValue = definitionValue as Record<string, unknown>;
    const presentationValues = normalizedDefinitionValue.presentationValues;

    if (presentationValues) {
      normalizedDefinitionValue.presentationValues = Array.isArray(presentationValues)
        ? presentationValues
        : [presentationValues];
    }

    return normalizedDefinitionValue;
  });
}

export function buildSettingsCatalogPayload(
  policy: Record<string, unknown>
): { body: Record<string, unknown>; warning?: string } {
  const settings = policy.settings;
  const policyName = (policy.name || policy.displayName) as string;
  let warning: string | undefined;

  if (settings && containsSecretPlaceholders(settings)) {
    warning = `Policy "${policyName}" contains placeholder values that require manual configuration with actual secrets.`;
  }

  const cleanedPolicy = cleanSettingsCatalogPolicy(policy);
  normalizeToName(cleanedPolicy);
  if (cleanedPolicy.name) delete cleanedPolicy.displayName;

  return warning !== undefined ? { body: cleanedPolicy, warning } : { body: cleanedPolicy };
}

export async function createSettingsCatalogPolicy(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string; warning?: string }> {
  const { body, warning } = buildSettingsCatalogPayload(policy);
  const result = await client.post<{ id: string }>(
    "/deviceManagement/configurationPolicies",
    body
  );

  return warning !== undefined ? { ...result, warning } : result;
}

export function buildDeviceConfigurationPayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleanedPolicy = cleanPolicyRecursively(policy) as Record<string, unknown>;
  cleanedPolicy.description = addHydrationMarker(cleanedPolicy.description as string | undefined);
  return cleanedPolicy;
}

/**
 * Create a Device Configuration policy (includes UpdatePolicies/WUfB rings)
 */
export async function createDeviceConfigurationPolicy(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  return client.post<{ id: string }>(
    "/deviceManagement/deviceConfigurations",
    buildDeviceConfigurationPayload(policy)
  );
}

export function buildDriverUpdateProfilePayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleanedPolicy = cleanPolicyRecursively(policy) as Record<string, unknown>;
  cleanedPolicy.description = addHydrationMarker(cleanedPolicy.description as string | undefined);
  return cleanedPolicy;
}

/**
 * Create a Driver Update Profile (WUfB Drivers)
 * Note: The Graph API may return an empty body on success (201 Created),
 * so we fall back to querying by name to get the ID.
 */
export async function createDriverUpdateProfile(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  const cleanedPolicy = buildDriverUpdateProfilePayload(policy);
  const displayName = cleanedPolicy.displayName as string;

  const result = await client.post<{ id?: string }>(
    "/deviceManagement/windowsDriverUpdateProfiles",
    cleanedPolicy
  );

  if (result.id) {
    return { id: result.id };
  }

  console.log(`[PolicyCreators] Driver Update Profile created but no ID returned, querying by name: "${displayName}"`);
  const profiles = await client.getCollection<{ id: string; displayName: string }>(
    `/deviceManagement/windowsDriverUpdateProfiles?$select=id,displayName`
  );

  const createdProfile = profiles.find(
    (p) => isRunVisibleName(p.displayName) && namesMatch(p.displayName, displayName)
  );

  if (createdProfile) {
    return { id: createdProfile.id };
  }

  console.warn(`[PolicyCreators] Created Driver Update Profile "${displayName}" but could not find ID`);
  return { id: "" };
}

export function buildBaselineCompliancePayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;
  delete cleaned.id;
  cleaned.description = addHydrationMarker(cleaned.description as string | undefined);
  return cleaned;
}

/**
 * Create a baseline compliance policy
 */
export async function createBaselineCompliancePolicy(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  return client.post<{ id: string }>(
    "/deviceManagement/deviceCompliancePolicies",
    buildBaselineCompliancePayload(policy)
  );
}

export function buildCISCompliancePayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;

  delete cleaned.id;
  removeCISMetadata(cleaned);
  delete cleaned.assignments;
  cleaned.description = addHydrationMarker(cleaned.description as string | undefined);
  normalizeToDisplayName(cleaned);

  return cleaned;
}

export async function createCISCompliancePolicy(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  return client.post<{ id: string }>(
    "/deviceManagement/deviceCompliancePolicies",
    buildCISCompliancePayload(policy)
  );
}

export function buildCISGroupPolicyConfigurationPayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;

  delete cleaned.id;
  removeCISMetadata(cleaned);
  cleaned.description = addHydrationMarker(cleaned.description as string | undefined);
  normalizeToDisplayName(cleaned);
  normalizeGroupPolicyDefinitionValues(cleaned);

  return cleaned;
}

export async function createCISGroupPolicyConfiguration(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  return client.post<{ id: string }>(
    "/deviceManagement/groupPolicyConfigurations",
    buildCISGroupPolicyConfigurationPayload(policy)
  );
}

export function buildCISSecurityIntentPayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;

  delete cleaned.id;
  removeCISMetadata(cleaned);

  return {
    displayName: cleaned.displayName,
    description: addHydrationMarker(cleaned.description as string | undefined),
    templateId: cleaned.templateId,
    roleScopeTagIds: cleaned.roleScopeTagIds,
    settings: cleaned.settings ?? [],
  };
}

export async function createCISSecurityIntent(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  return client.post<{ id: string }>(
    "/deviceManagement/intents",
    buildCISSecurityIntentPayload(policy)
  );
}

export function buildV2CompliancePayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;

  delete cleaned.id;
  removeCISMetadata(cleaned);
  cleaned.description = addHydrationMarker(cleaned.description as string | undefined);
  normalizeToName(cleaned);

  const settings = cleaned.settings as Array<Record<string, unknown>> | undefined;
  if (settings && Array.isArray(settings)) {
    cleaned.settings = settings.map((setting) => {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(setting)) {
        if (key === "id" || key === "settingDefinitions") continue;
        if (/@odata\./.test(key) && key !== "@odata.type") continue;
        result[key] = value;
      }
      return result;
    });
  }

  return cleaned;
}

export async function createV2CompliancePolicy(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  const cleaned = buildV2CompliancePayload(policy);

  console.log(`[V2 Compliance] Creating policy: "${cleaned.name}"`);
  console.log(`[V2 Compliance] Policy payload keys:`, Object.keys(cleaned));

  const result = await client.post<{ id: string }>(
    "/deviceManagement/compliancePolicies",
    cleaned
  );

  console.log(`[V2 Compliance] Policy created with ID: ${result.id}`);
  return result;
}

export function buildCISDeviceConfigurationPayload(
  policy: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(policy) as Record<string, unknown>;

  delete cleaned.id;
  removeCISMetadata(cleaned);
  cleaned.description = addHydrationMarker(cleaned.description as string | undefined);
  normalizeToDisplayName(cleaned);

  return cleaned;
}

export async function createCISDeviceConfiguration(
  client: GraphClient,
  policy: Record<string, unknown>
): Promise<{ id: string }> {
  const cleaned = buildCISDeviceConfigurationPayload(policy);

  console.log(`[CIS Device Config] Creating policy: "${cleaned.displayName}"`);

  const result = await client.post<{ id: string }>(
    "/deviceManagement/deviceConfigurations",
    cleaned
  );

  console.log(`[CIS Device Config] Policy created with ID: ${result.id}`);
  return result;
}
