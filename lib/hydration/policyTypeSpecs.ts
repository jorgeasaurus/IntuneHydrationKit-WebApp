/**
 * Shared declarative registry for Intune policy types (Settings Catalog, V2 Compliance,
 * V1 Compliance, Device Configuration, Group Policy Configuration, Driver Update Profiles,
 * and Security Intents).
 *
 * Consumed by `baselineTask.ts`, `cisBaselineTask.ts`, `batchExecutor.ts`, and `conflicts.ts`
 * to eliminate duplicated policy-type switch statements while preserving 100% of OIB and CIS
 * safety invariants (secret warnings, V2 dual-cache fail-closed lookup, baseline drift evidence).
 */

import type { GraphClient } from "@/lib/graph/client";
import type { CISPolicyType, ExecutionContext, TenantCacheKey } from "./types";
import type { CompareKind } from "./drift/compare";
import {
  buildBaselineCompliancePayload,
  buildCISCompliancePayload,
  buildCISDeviceConfigurationPayload,
  buildCISGroupPolicyConfigurationPayload,
  buildCISSecurityIntentPayload,
  buildDeviceConfigurationPayload,
  buildDriverUpdateProfilePayload,
  buildSettingsCatalogPayload,
  buildV2CompliancePayload,
  createBaselineCompliancePolicy,
  createCISCompliancePolicy,
  createCISDeviceConfiguration,
  createCISGroupPolicyConfiguration,
  createCISSecurityIntent,
  createDeviceConfigurationPolicy,
  createDriverUpdateProfile,
  createSettingsCatalogPolicy,
  createV2CompliancePolicy,
} from "./policyCreators";

export interface PolicyPayloadResult {
  body: Record<string, unknown>;
  warning?: string;
}

export interface PolicyCreateResult {
  id: string;
  warning?: string;
}

export interface PolicyCacheEntry {
  id: string;
  name?: string;
  displayName?: string;
  description?: string;
}

export type PolicyCompareConfig =
  | { kind: CompareKind; readType: string }
  | { reason: string };

export interface PolicyTypeSpec {
  readonly policyType: CISPolicyType;
  readonly endpoint: string;
  readonly cacheKey: TenantCacheKey;
  /** Secondary cache checked for V2Compliance (fail-closed if missing). */
  readonly fallbackCacheKey?: TenantCacheKey;
  readonly nameField: "name" | "displayName";
  readonly label: string;
  /** Match type passed to `findBaselineMatch` / `recordBaselineMatch` for OIB evidence. */
  readonly baselineEvidenceType?: string;
  readonly batchableInOib: boolean;
  readonly batchableInCis: boolean;
  readonly compare: PolicyCompareConfig;
  readonly buildOibPayload: (policy: Record<string, unknown>) => PolicyPayloadResult;
  readonly buildCisPayload: (policy: Record<string, unknown>) => PolicyPayloadResult;
  readonly createOib: (
    client: GraphClient,
    policy: Record<string, unknown>
  ) => Promise<PolicyCreateResult>;
  readonly createCis: (
    client: GraphClient,
    policy: Record<string, unknown>
  ) => Promise<PolicyCreateResult>;
  readonly pushToCache: (
    context: ExecutionContext,
    entry: { id: string; name?: string; displayName?: string; description?: string }
  ) => void;
}

function wrapBodyBuilder(
  builder: (policy: Record<string, unknown>) => Record<string, unknown>
): (policy: Record<string, unknown>) => PolicyPayloadResult {
  return (policy) => ({ body: builder(policy) });
}

export const POLICY_TYPE_SPECS: Readonly<Record<CISPolicyType, PolicyTypeSpec>> = {
  SettingsCatalog: {
    policyType: "SettingsCatalog",
    endpoint: "/deviceManagement/configurationPolicies",
    cacheKey: "cachedSettingsCatalogPolicies",
    nameField: "name",
    label: "Settings Catalog policy",
    baselineEvidenceType: "SettingsCatalog",
    batchableInOib: true,
    batchableInCis: true,
    compare: { kind: "SettingsCatalog", readType: "SettingsCatalog" },
    buildOibPayload: buildSettingsCatalogPayload,
    buildCisPayload: buildSettingsCatalogPayload,
    createOib: createSettingsCatalogPolicy,
    createCis: createSettingsCatalogPolicy,
    pushToCache: (context, { id, name, description }) => {
      if (name) {
        context.cachedSettingsCatalogPolicies?.push({
          id,
          name,
          ...(description !== undefined ? { description } : {}),
        });
      }
    },
  },
  V2Compliance: {
    policyType: "V2Compliance",
    endpoint: "/deviceManagement/compliancePolicies",
    cacheKey: "cachedV2CompliancePolicies",
    fallbackCacheKey: "cachedSettingsCatalogPolicies",
    nameField: "name",
    label: "V2 Compliance policy",
    batchableInOib: true,
    batchableInCis: true,
    compare: { reason: "Settings Catalog compliance settings are not compared." },
    buildOibPayload: wrapBodyBuilder(buildV2CompliancePayload),
    buildCisPayload: wrapBodyBuilder(buildV2CompliancePayload),
    createOib: createV2CompliancePolicy,
    createCis: createV2CompliancePolicy,
    pushToCache: (context, { id, name, description }) => {
      if (name) {
        context.cachedV2CompliancePolicies?.push({
          id,
          name,
          ...(description !== undefined ? { description } : {}),
        });
      }
    },
  },
  V1Compliance: {
    policyType: "V1Compliance",
    endpoint: "/deviceManagement/deviceCompliancePolicies",
    cacheKey: "cachedCompliancePolicies",
    nameField: "displayName",
    label: "V1 Compliance policy",
    baselineEvidenceType: "CompliancePolicies",
    batchableInOib: false,
    batchableInCis: false,
    compare: { kind: "compliance", readType: "CompliancePolicies" },
    buildOibPayload: wrapBodyBuilder(buildBaselineCompliancePayload),
    buildCisPayload: wrapBodyBuilder(buildCISCompliancePayload),
    createOib: createBaselineCompliancePolicy,
    createCis: createCISCompliancePolicy,
    pushToCache: (context, { id, displayName, description }) => {
      context.cachedCompliancePolicies?.push({
        id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    },
  },
  DeviceConfiguration: {
    policyType: "DeviceConfiguration",
    endpoint: "/deviceManagement/deviceConfigurations",
    cacheKey: "cachedDeviceConfigurations",
    nameField: "displayName",
    label: "Device Configuration",
    baselineEvidenceType: "DeviceConfiguration",
    batchableInOib: true,
    batchableInCis: true,
    compare: { kind: "DeviceConfiguration", readType: "DeviceConfiguration" },
    buildOibPayload: wrapBodyBuilder(buildDeviceConfigurationPayload),
    buildCisPayload: wrapBodyBuilder(buildCISDeviceConfigurationPayload),
    createOib: createDeviceConfigurationPolicy,
    createCis: createCISDeviceConfiguration,
    pushToCache: (context, { id, displayName, description }) => {
      context.cachedDeviceConfigurations?.push({
        id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    },
  },
  GroupPolicyConfiguration: {
    policyType: "GroupPolicyConfiguration",
    endpoint: "/deviceManagement/groupPolicyConfigurations",
    cacheKey: "cachedGroupPolicyConfigurations",
    nameField: "displayName",
    label: "Group Policy Configuration",
    batchableInOib: true,
    batchableInCis: true,
    compare: { reason: "Administrative Template settings are not compared." },
    buildOibPayload: wrapBodyBuilder(buildCISGroupPolicyConfigurationPayload),
    buildCisPayload: wrapBodyBuilder(buildCISGroupPolicyConfigurationPayload),
    createOib: createCISGroupPolicyConfiguration,
    createCis: createCISGroupPolicyConfiguration,
    pushToCache: (context, { id, displayName, description }) => {
      context.cachedGroupPolicyConfigurations?.push({
        id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    },
  },
  DriverUpdateProfiles: {
    policyType: "DriverUpdateProfiles",
    endpoint: "/deviceManagement/windowsDriverUpdateProfiles",
    cacheKey: "cachedDriverUpdateProfiles",
    nameField: "displayName",
    label: "Driver Update Profile",
    baselineEvidenceType: "DriverUpdateProfiles",
    batchableInOib: true,
    batchableInCis: false,
    compare: { kind: "DriverUpdateProfiles", readType: "DriverUpdateProfiles" },
    buildOibPayload: wrapBodyBuilder(buildDriverUpdateProfilePayload),
    buildCisPayload: wrapBodyBuilder(buildDriverUpdateProfilePayload),
    createOib: createDriverUpdateProfile,
    createCis: createDriverUpdateProfile,
    pushToCache: (context, { id, displayName, description }) => {
      if (displayName) {
        context.cachedDriverUpdateProfiles?.push({
          id,
          displayName,
          ...(description !== undefined ? { description } : {}),
        });
      }
    },
  },
  SecurityIntent: {
    policyType: "SecurityIntent",
    endpoint: "/deviceManagement/intents",
    cacheKey: "cachedSecurityIntents",
    nameField: "displayName",
    label: "Security Intent",
    batchableInOib: true,
    batchableInCis: true,
    compare: { reason: "Endpoint Security intent settings are not compared." },
    buildOibPayload: wrapBodyBuilder(buildCISSecurityIntentPayload),
    buildCisPayload: wrapBodyBuilder(buildCISSecurityIntentPayload),
    createOib: createCISSecurityIntent,
    createCis: createCISSecurityIntent,
    pushToCache: (context, { id, displayName, description }) => {
      context.cachedSecurityIntents?.push({
        id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    },
  },
};

const POLICY_SPECS_BY_ENDPOINT: ReadonlyMap<string, PolicyTypeSpec> = new Map(
  Object.values(POLICY_TYPE_SPECS).map((spec) => [spec.endpoint, spec])
);

export function getPolicyTypeSpecByEndpoint(endpoint: string): PolicyTypeSpec | undefined {
  return POLICY_SPECS_BY_ENDPOINT.get(endpoint);
}

/**
 * Read a policy cache array from `context` as a uniform `PolicyCacheEntry[]`.
 * Returns undefined when the cache has not been loaded (preserves fail-closed callers).
 */
export function getPolicyCacheEntries(
  context: ExecutionContext,
  cacheKey: TenantCacheKey
): PolicyCacheEntry[] | undefined {
  const list = context[cacheKey];
  if (!Array.isArray(list)) return undefined;
  return list as PolicyCacheEntry[];
}

export function getPolicyEntryName(
  spec: PolicyTypeSpec,
  entry: PolicyCacheEntry
): string | undefined {
  return spec.nameField === "name" ? entry.name : entry.displayName;
}
