/**
 * Baseline Task Executor
 * Handles create and delete operations for OpenIntuneBaseline policies.
 * Routes to the appropriate Graph API endpoint via the shared `POLICY_TYPE_SPECS` registry.
 */

import type { HydrationTask } from "@/types/hydration";
import type { CISPolicyType, ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { detectCISPolicyType } from "../policyDetection";
import {
  POLICY_TYPE_SPECS,
  getPolicyEntryName,
  type PolicyCacheEntry,
} from "../policyTypeSpecs";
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
import type { AppProtectionTemplate, BaselinePolicy } from "@/lib/templates/loader";
import { isRunCancelledError } from "@/lib/utils/retry";

function checkUnfilledPlaceholders(
  task: HydrationTask,
  template: BaselinePolicy,
  policyName: string
): ExecutionResult | undefined {
  const unfilledPlaceholders = findTemplatePlaceholders(template);
  if (unfilledPlaceholders.length === 0) return undefined;
  const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
  console.warn(`[Baseline Task] Skipping "${policyName}" - ${reason}`);
  return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
}

async function createAppProtectionBaseline(
  task: HydrationTask,
  template: BaselinePolicy,
  policyName: string,
  context: ExecutionContext
): Promise<ExecutionResult> {
  const platform =
    template["@odata.type"] === "#microsoft.graph.iosManagedAppProtection" ? "iOS" : "android";
  const expectedType =
    platform === "iOS"
      ? "#microsoft.graph.iosManagedAppProtection"
      : "#microsoft.graph.androidManagedAppProtection";
  const appProtectionPolicies = requireTenantCache(context, "cachedAppProtectionPolicies");
  const platformPolicies = appProtectionPolicies.filter((policy) =>
    policy._platform ? policy._platform === platform : policy["@odata.type"] === expectedType
  );
  const existingPolicy = findBaselineMatch("AppProtection", policyName, platformPolicies);
  if (existingPolicy) {
    await recordBaselineMatch(task, template, existingPolicy, "AppProtection", context.client);
    console.log(`[Baseline Task] App Protection policy already exists, skipping: "${policyName}"`);
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }
  const placeholderSkip = checkUnfilledPlaceholders(task, template, policyName);
  if (placeholderSkip) return placeholderSkip;
  if (context.isPreview) {
    return { task, success: true, skipped: false };
  }
  const created = await createAppProtectionPolicy(context.client, template as AppProtectionTemplate);
  appProtectionPolicies.push(created);
  return {
    task,
    success: true,
    skipped: false,
    ...(created.id !== undefined ? { createdId: created.id } : {}),
  };
}

async function findExistingOibPolicy(
  policyType: CISPolicyType,
  task: HydrationTask,
  template: BaselinePolicy,
  policyName: string,
  context: ExecutionContext
): Promise<boolean> {
  const spec = POLICY_TYPE_SPECS[policyType];
  const primaryCache = requireTenantCache(context, spec.cacheKey) as PolicyCacheEntry[];

  if (spec.baselineEvidenceType) {
    const existing = findBaselineMatch(spec.baselineEvidenceType, policyName, primaryCache);
    if (!existing) return false;
    await recordBaselineMatch(task, template, existing, spec.baselineEvidenceType, context.client);
    console.log(`[Baseline Task] ${spec.label} already exists (cache), skipping: "${policyName}"`);
    return true;
  }

  const primaryMatch = findExistingByName(primaryCache, policyName, (item) =>
    getPolicyEntryName(spec, item)
  );
  if (primaryMatch) return true;

  if (spec.fallbackCacheKey) {
    // V2 policies can also appear in the Settings Catalog list; fail closed if that cache did not load.
    const fallbackCache = requireTenantCache(context, spec.fallbackCacheKey) as PolicyCacheEntry[];
    return Boolean(findExistingByName(fallbackCache, policyName, (item) => item.name));
  }
  return false;
}

async function createStandardBaselinePolicy(
  policyType: CISPolicyType,
  task: HydrationTask,
  template: BaselinePolicy,
  policyName: string,
  context: ExecutionContext
): Promise<ExecutionResult> {
  const spec = POLICY_TYPE_SPECS[policyType];
  const alreadyExists = await findExistingOibPolicy(policyType, task, template, policyName, context);
  if (alreadyExists) {
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }

  const placeholderSkip = checkUnfilledPlaceholders(task, template, policyName);
  if (placeholderSkip) return placeholderSkip;
  if (context.isPreview) {
    return { task, success: true, skipped: false };
  }

  const created = await spec.createOib(context.client, template as Record<string, unknown>);
  spec.pushToCache(context, {
    id: created.id,
    name: policyName,
    displayName: policyName,
    description: "",
  });
  return {
    task,
    success: true,
    skipped: false,
    createdId: created.id,
    ...(created.warning ? { warning: created.warning } : {}),
  };
}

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
  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  const found = findBaselineTemplate(task, context);
  if (!found) {
    console.error(`[Baseline Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const template = resolveOIBOrganizationId(found, context.tenantId);
  const policyType =
    getOIBPolicyType(template) ?? detectCISPolicyType(template as Record<string, unknown>);
  const policyName = template.name || template.displayName || task.itemName;

  console.log(`[Baseline Task] Processing "${policyName}" (type: ${policyType})`);

  try {
    if (policyType === "AppProtection") {
      return await createAppProtectionBaseline(task, template, policyName, context);
    }
    return await createStandardBaselinePolicy(policyType, task, template, policyName, context);
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Baseline Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
