/* oxlint-disable react-doctor/async-await-in-loop -- polling waits for Graph propagation and must remain sequential. */
/**
 * CIS Baseline Task Executor
 * Handles create and delete operations for CIS Intune Baseline policies
 * Routes to correct API based on policy type (V2Compliance, V1Compliance, DeviceConfiguration, SettingsCatalog)
 */

import { HydrationTask } from "@/types/hydration";
import { CISPolicyType, ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { detectCISPolicyType } from "../policyDetection";
import {
  createSettingsCatalogPolicy,
  createV2CompliancePolicy,
  createCISCompliancePolicy,
  createCISDeviceConfiguration,
  createCISGroupPolicyConfiguration,
  createCISSecurityIntent,
} from "../policyCreators";
import { findCISBaselineTemplate, findExistingByName, normalizeName, requireTenantCache } from "../utils";
import {
  findTemplatePlaceholders,
  formatUnfilledPlaceholdersSkipReason,
  resolveOIBOrganizationId,
} from "../templatePlaceholders";
import { isStrictPrefix } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

const CIS_POLICY_TYPE_ENDPOINTS: Record<CISPolicyType, string> = {
  SettingsCatalog: "/deviceManagement/configurationPolicies",
  V2Compliance: "/deviceManagement/compliancePolicies",
  V1Compliance: "/deviceManagement/deviceCompliancePolicies",
  DeviceConfiguration: "/deviceManagement/deviceConfigurations",
  GroupPolicyConfiguration: "/deviceManagement/groupPolicyConfigurations",
  DriverUpdateProfiles: "/deviceManagement/windowsDriverUpdateProfiles",
  SecurityIntent: "/deviceManagement/intents",
};

const seenCisRunKeys = new WeakMap<ExecutionContext, Set<string>>();

function getCisDedupKey(policyType: CISPolicyType, policyName: string): string {
  const endpoint = CIS_POLICY_TYPE_ENDPOINTS[policyType];
  const dedupName = isStrictPrefix() ? policyName : normalizeName(policyName);
  return `${endpoint}::${dedupName}`;
}

function getSeenCisKeys(context: ExecutionContext): Set<string> {
  let keys = seenCisRunKeys.get(context);
  if (!keys) {
    keys = new Set<string>();
    seenCisRunKeys.set(context, keys);
  }
  return keys;
}

function duplicateTemplateInRun(
  task: HydrationTask,
  policyType: CISPolicyType,
  policyName: string,
): ExecutionResult {
  const reason = `${policyType} "${policyName}" duplicate template already queued in this run`;
  console.log(`[CIS Baseline Task] ${reason}`);
  return { task, success: true, skipped: true, skipKind: "noOp", error: reason };
}

function alreadyExists(task: HydrationTask, label: string, policyName: string): ExecutionResult {
  console.log(`[CIS Baseline Task] ${label} already exists, skipping: "${policyName}"`);
  return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
}

/**
 * Execute a CIS Baseline task (create or delete)
 * Routes to correct endpoint based on policy type
 */
export async function executeCISBaselineTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver, so the sequential and parallel paths give the same outcome.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  const { client, operationMode: mode, isPreview } = context;

  const rawTemplate = findCISBaselineTemplate(task);

  if (!rawTemplate) {
    console.error(`[CIS Baseline Task] Template not found for: "${task.templatePath || task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const template = resolveOIBOrganizationId(rawTemplate, context.tenantId);

  // Detect the policy type for proper routing
  const policyType = detectCISPolicyType(template as Record<string, unknown>);
  const odataType = template["@odata.type"] as string || "";
  const policyName = template.displayName || (template as Record<string, unknown>).name as string || task.itemName;

  console.log(`[CIS Baseline Task] Processing "${policyName}" (type: ${policyType}, @odata.type: ${odataType})`);

  if (mode === "create") {
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    const placeholderSkipResult = (): ExecutionResult | undefined => {
      if (unfilledPlaceholders.length === 0) return undefined;
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[CIS Baseline Task] Skipping "${policyName}" - ${reason}`);
      return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
    };

    const seenKeys = getSeenCisKeys(context);
    const dedupKey = getCisDedupKey(policyType, policyName);

    try {
      switch (policyType) {
        case "GroupPolicyConfiguration": {
          const groupPolicyConfigurations = requireTenantCache(context, "cachedGroupPolicyConfigurations");
          if (findExistingByName(groupPolicyConfigurations, policyName, (policy) => policy.displayName)) {
            return alreadyExists(task, "Group Policy Configuration", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const createdGroupPolicy = await createCISGroupPolicyConfiguration(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          groupPolicyConfigurations.push({ id: createdGroupPolicy.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: createdGroupPolicy.id };
        }

        case "SecurityIntent": {
          const securityIntents = requireTenantCache(context, "cachedSecurityIntents");
          if (findExistingByName(securityIntents, policyName, (policy) => policy.displayName)) {
            return alreadyExists(task, "Security Intent", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const createdIntent = await createCISSecurityIntent(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          securityIntents.push({ id: createdIntent.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: createdIntent.id };
        }

        case "V2Compliance": {
          // Settings Catalog compliance -> /compliancePolicies
          const v2CompliancePolicies = requireTenantCache(context, "cachedV2CompliancePolicies");
          // V2 policies can also appear in the Settings Catalog list; fail closed if that cache did not load.
          const existingV2Policy =
            findExistingByName(v2CompliancePolicies, policyName, (policy) => policy.name) ??
            findExistingByName(
              requireTenantCache(context, "cachedSettingsCatalogPolicies"),
              policyName,
              (policy) => policy.name
            );
          if (existingV2Policy) {
            return alreadyExists(task, "V2 Compliance policy", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const v2Created = await createV2CompliancePolicy(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          v2CompliancePolicies.push({ id: v2Created.id, name: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: v2Created.id };
        }

        case "V1Compliance": {
          // Legacy compliance -> /deviceCompliancePolicies
          const compliancePolicies = requireTenantCache(context, "cachedCompliancePolicies");
          if (findExistingByName(compliancePolicies, policyName, (policy) => policy.displayName)) {
            return alreadyExists(task, "V1 Compliance policy", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const v1Created = await createCISCompliancePolicy(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          compliancePolicies.push({ id: v1Created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: v1Created.id };
        }

        case "DeviceConfiguration": {
          // Device configuration -> /deviceConfigurations
          const deviceConfigurations = requireTenantCache(context, "cachedDeviceConfigurations");
          if (findExistingByName(deviceConfigurations, policyName, (policy) => policy.displayName)) {
            return alreadyExists(task, "Device Configuration", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const dcCreated = await createCISDeviceConfiguration(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          deviceConfigurations.push({ id: dcCreated.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: dcCreated.id };
        }

        case "SettingsCatalog":
        default: {
          // Settings Catalog -> /configurationPolicies
          const settingsCatalogPolicies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
          if (findExistingByName(settingsCatalogPolicies, policyName, (policy) => policy.name)) {
            return alreadyExists(task, "Settings Catalog policy", policyName);
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (seenKeys.has(dedupKey)) return duplicateTemplateInRun(task, policyType, policyName);
          if (isPreview) {
            seenKeys.add(dedupKey);
            return { task, success: true, skipped: false };
          }
          const scCreated = await createSettingsCatalogPolicy(client, template as Record<string, unknown>);
          seenKeys.add(dedupKey);
          settingsCatalogPolicies.push({ id: scCreated.id, name: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: scCreated.id, warning: scCreated.warning };
        }
      }
    } catch (error) {
      if (isRunCancelledError(error)) throw error;
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[CIS Baseline Task] Failed to create policy: "${policyName}"`, error);
      return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
    }
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
