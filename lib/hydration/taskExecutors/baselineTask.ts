/**
 * Baseline Task Executor
 * Handles create and delete operations for OpenIntuneBaseline policies
 * Routes to correct API based on policy type (Settings Catalog, Device Configuration, etc.)
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { detectCISPolicyType } from "../policyDetection";
import {
  createSettingsCatalogPolicy,
  createDeviceConfigurationPolicy,
  createDriverUpdateProfile,
  createBaselineCompliancePolicy,
  createV2CompliancePolicy,
  createCISGroupPolicyConfiguration,
  createCISSecurityIntent,
} from "../policyCreators";
import {
  findBaselineTemplate,
  findExistingByName,
  getOIBPolicyType,
  requireTenantCache,
} from "../utils";
import { findBaselineMatch, recordBaselineMatch } from "../baselineEvidence";
import {
  findTemplatePlaceholders,
  formatUnfilledPlaceholdersSkipReason,
  resolveOIBOrganizationId,
} from "../templatePlaceholders";
import { createAppProtectionPolicy } from "@/lib/graph/appProtection";
import { AppProtectionTemplate } from "@/lib/templates/loader";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * Execute a baseline task (create or delete)
 * Routes to correct API based on policy type
 */
export async function executeBaselineTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver, so the sequential and parallel paths give the same outcome.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  const { client, operationMode: mode, isPreview } = context;

  let template = findBaselineTemplate(task, context);
  if (!template) {
    console.error(`[Baseline Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  template = resolveOIBOrganizationId(template, context.tenantId);

  const policyType = getOIBPolicyType(template) ?? detectCISPolicyType(template as Record<string, unknown>);
  const policyName = template.name || template.displayName || task.itemName;

  console.log(`[Baseline Task] Processing "${policyName}" (type: ${policyType})`);

  if (mode === "create") {
    // Same rule as Import-IntuneBaseline: a template with an unfilled placeholder is not sent.
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    const placeholderSkipResult = (): ExecutionResult | undefined => {
      if (unfilledPlaceholders.length === 0) return undefined;
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[Baseline Task] Skipping "${policyName}" - ${reason}`);
      return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
    };

    try {
      switch (policyType) {
        case "V1Compliance": {
          const compliancePolicies = requireTenantCache(context, "cachedCompliancePolicies");
          const existingCompliancePolicy = findBaselineMatch("CompliancePolicies", policyName, compliancePolicies);

          if (existingCompliancePolicy) {
            await recordBaselineMatch(task, template, existingCompliancePolicy, "CompliancePolicies", client);
            console.log(`[Baseline Task] Compliance policy already exists (cache), skipping: "${policyName}"`);
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }

          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createBaselineCompliancePolicy(client, template as Record<string, unknown>);
          compliancePolicies.push({ id: created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "V2Compliance": {
          const v2Policies = requireTenantCache(context, "cachedV2CompliancePolicies");
          // V2 policies can also appear in the Settings Catalog list; fail closed if that cache did not load.
          const existingV2 =
            findExistingByName(v2Policies, policyName, (policy) => policy.name) ??
            findExistingByName(
              requireTenantCache(context, "cachedSettingsCatalogPolicies"),
              policyName,
              (policy) => policy.name
            );
          if (existingV2) {
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createV2CompliancePolicy(client, template as Record<string, unknown>);
          v2Policies.push({ id: created.id, name: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "AppProtection": {
          const platform = template["@odata.type"] === "#microsoft.graph.iosManagedAppProtection" ? "iOS" : "android";
          const appProtectionPolicies = requireTenantCache(context, "cachedAppProtectionPolicies");
          const platformPolicies = appProtectionPolicies.filter((policy) => {
            if (policy._platform) return policy._platform === platform;
            const expectedType =
              platform === "iOS"
                ? "#microsoft.graph.iosManagedAppProtection"
                : "#microsoft.graph.androidManagedAppProtection";
            return policy["@odata.type"] === expectedType;
          });
          const existingPolicy = findBaselineMatch("AppProtection", policyName, platformPolicies);
          if (existingPolicy) {
            await recordBaselineMatch(task, template, existingPolicy, "AppProtection", client);
            console.log(`[Baseline Task] App Protection policy already exists, skipping: "${policyName}"`);
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createAppProtectionPolicy(client, template as AppProtectionTemplate);
          appProtectionPolicies.push(created);
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "DeviceConfiguration": {
          const policies = requireTenantCache(context, "cachedDeviceConfigurations");
          const existingPolicy = findBaselineMatch("DeviceConfiguration", policyName, policies);
          if (existingPolicy) {
            await recordBaselineMatch(task, template, existingPolicy, "DeviceConfiguration", client);
            console.log(`[Baseline Task] Device Configuration policy already exists, skipping: "${policyName}"`);
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createDeviceConfigurationPolicy(client, template as Record<string, unknown>);
          policies.push({ id: created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "DriverUpdateProfiles": {
          const policies = requireTenantCache(context, "cachedDriverUpdateProfiles");
          const existingProfile = findBaselineMatch("DriverUpdateProfiles", policyName, policies);
          if (existingProfile) {
            await recordBaselineMatch(task, template, existingProfile, "DriverUpdateProfiles", client);
            console.log(`[Baseline Task] Driver Update Profile already exists, skipping: "${policyName}"`);
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createDriverUpdateProfile(client, template as Record<string, unknown>);
          policies.push({ id: created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "GroupPolicyConfiguration": {
          const gpoPolicies = requireTenantCache(context, "cachedGroupPolicyConfigurations");
          if (findExistingByName(gpoPolicies, policyName, (policy) => policy.displayName)) {
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createCISGroupPolicyConfiguration(client, template as Record<string, unknown>);
          gpoPolicies.push({ id: created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "SecurityIntent": {
          const intents = requireTenantCache(context, "cachedSecurityIntents");
          if (findExistingByName(intents, policyName, (policy) => policy.displayName)) {
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }
          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }
          const created = await createCISSecurityIntent(client, template as Record<string, unknown>);
          intents.push({ id: created.id, displayName: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id };
        }

        case "SettingsCatalog":
        default: {
          const settingsCatalogPolicies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
          const existingSettingsPolicy = findBaselineMatch("SettingsCatalog", policyName, settingsCatalogPolicies);

          if (existingSettingsPolicy) {
            await recordBaselineMatch(task, template, existingSettingsPolicy, "SettingsCatalog", client);
            console.log(`[Baseline Task] Settings Catalog policy already exists (cache), skipping: "${policyName}"`);
            return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
          }

          const placeholderSkip = placeholderSkipResult();
          if (placeholderSkip) return placeholderSkip;
          if (isPreview) {
            return { task, success: true, skipped: false };
          }

          const created = await createSettingsCatalogPolicy(client, template as Record<string, unknown>);
          settingsCatalogPolicies.push({ id: created.id, name: policyName, description: "" });
          return { task, success: true, skipped: false, createdId: created.id, warning: created.warning };
        }
      }
    } catch (error) {
      if (isRunCancelledError(error)) throw error;
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[Baseline Task] Failed to create policy: "${policyName}"`, error);
      return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
    }
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
