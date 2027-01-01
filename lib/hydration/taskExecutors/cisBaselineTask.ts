/**
 * CIS Baseline Task Executor
 * Handles create and delete operations for CIS Intune Baseline policies.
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
  findCISBaselineTemplate,
  findExistingByName,
  normalizeName,
  requireTenantCache,
} from "../utils";
import {
  findTemplatePlaceholders,
  formatUnfilledPlaceholdersSkipReason,
  resolveOIBOrganizationId,
} from "../templatePlaceholders";
import { isStrictPrefix } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

const seenCisRunKeys = new WeakMap<ExecutionContext, Set<string>>();

function getCisDedupKey(policyType: CISPolicyType, policyName: string): string {
  const endpoint = POLICY_TYPE_SPECS[policyType].endpoint;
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

function findExistingCisPolicy(
  policyType: CISPolicyType,
  policyName: string,
  context: ExecutionContext
): boolean {
  const spec = POLICY_TYPE_SPECS[policyType];
  const primaryCache = requireTenantCache(context, spec.cacheKey) as PolicyCacheEntry[];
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

async function createCisPolicy(
  policyType: CISPolicyType,
  task: HydrationTask,
  template: Record<string, unknown>,
  policyName: string,
  context: ExecutionContext
): Promise<ExecutionResult> {
  const spec = POLICY_TYPE_SPECS[policyType];
  if (findExistingCisPolicy(policyType, policyName, context)) {
    console.log(`[CIS Baseline Task] ${spec.label} already exists, skipping: "${policyName}"`);
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }

  const unfilledPlaceholders = findTemplatePlaceholders(template);
  if (unfilledPlaceholders.length > 0) {
    const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
    console.warn(`[CIS Baseline Task] Skipping "${policyName}" - ${reason}`);
    return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
  }

  const seenKeys = getSeenCisKeys(context);
  const dedupKey = getCisDedupKey(policyType, policyName);
  if (seenKeys.has(dedupKey)) {
    const reason = `${policyType} "${policyName}" duplicate template already queued in this run`;
    console.log(`[CIS Baseline Task] ${reason}`);
    return { task, success: true, skipped: true, skipKind: "noOp", error: reason };
  }

  if (context.isPreview) {
    seenKeys.add(dedupKey);
    return { task, success: true, skipped: false };
  }

  const created = await spec.createCis(context.client, template);
  seenKeys.add(dedupKey);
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
  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  const rawTemplate = findCISBaselineTemplate(task);
  if (!rawTemplate) {
    console.error(`[CIS Baseline Task] Template not found for: "${task.templatePath || task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const template = resolveOIBOrganizationId(rawTemplate, context.tenantId);
  const policyType = detectCISPolicyType(template as Record<string, unknown>);
  const odataType = (template["@odata.type"] as string) || "";
  const policyName =
    template.displayName || ((template as Record<string, unknown>).name as string) || task.itemName;

  console.log(
    `[CIS Baseline Task] Processing "${policyName}" (type: ${policyType}, @odata.type: ${odataType})`
  );

  try {
    return await createCisPolicy(
      policyType,
      task,
      template as Record<string, unknown>,
      policyName,
      context
    );
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[CIS Baseline Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
