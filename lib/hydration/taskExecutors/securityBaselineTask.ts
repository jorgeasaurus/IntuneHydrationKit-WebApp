/**
 * Microsoft Security Baseline Task Executor
 * Handles create and delete operations for the Microsoft 365 Apps for Enterprise and
 * Microsoft Defender for Endpoint security baselines. They are Settings Catalog policies
 * (/deviceManagement/configurationPolicies) that keep their baseline templateReference.
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { createSettingsCatalogPolicy } from "../policyCreators";
import { findTemplatePlaceholders, formatUnfilledPlaceholdersSkipReason } from "../templatePlaceholders";
import {
  LICENSE_SKIP_REASONS,
  findExistingByName,
  findSecurityBaselineTemplate,
  isDefenderForEndpointBaseline,
  requireTenantCache,
} from "../utils";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * Execute a Microsoft security baseline task (create or delete)
 */
export async function executeSecurityBaselineTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver and is never license-gated, so existing kit objects
  // can be removed after a license change (matches Import-IntuneBaseline).
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  const template = findSecurityBaselineTemplate(task);
  if (!template) {
    console.error(`[Security Baseline Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  // The engine skips the create before dispatch (getLicenseSkipReason); this keeps the executor safe on its own.
  if (context.hasDefenderForEndpointLicense === false && isDefenderForEndpointBaseline(template)) {
    return {
      task,
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: LICENSE_SKIP_REASONS.defenderForEndpoint,
    };
  }

  const policyName = template.name;

  try {
    const policies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
    if (findExistingByName(policies, policyName, (policy) => policy.name)) {
      console.log(`[Security Baseline Task] Settings Catalog policy already exists, skipping: "${policyName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    // Same rule as Import-IntuneBaseline: a template with an unfilled placeholder is not sent.
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    if (unfilledPlaceholders.length > 0) {
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[Security Baseline Task] Skipping "${policyName}" - ${reason}`);
      return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
    }

    if (context.isPreview) {
      return { task, success: true, skipped: false };
    }

    const created = await createSettingsCatalogPolicy(context.client, template as Record<string, unknown>);
    policies.push({ id: created.id, name: policyName, description: "" });
    return { task, success: true, skipped: false, createdId: created.id, warning: created.warning };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Security Baseline Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
