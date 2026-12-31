/**
 * Apple Software Update Task Executor
 * Handles create and delete operations for the Apple declarative device management (DDM)
 * software update policies. They are Settings Catalog policies (/deviceManagement/configurationPolicies).
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { createSettingsCatalogPolicy } from "../policyCreators";
import { findTemplatePlaceholders, formatUnfilledPlaceholdersSkipReason } from "../templatePlaceholders";
import { findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type AppleUpdateTemplate } from "@/lib/templates/loader";
import { namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * Find the Apple software update template of a task, by file path or by name.
 */
export function findAppleUpdateTemplate(task: HydrationTask): AppleUpdateTemplate | undefined {
  const templates = getCachedTemplates("appleUpdates") as AppleUpdateTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._appleUpdateFilePath === task.templatePath) ||
      namesMatch(template.name, task.itemName)
  );
}

/**
 * Execute an Apple software update task (create or delete)
 */
export async function executeAppleUpdateTask(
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

  const template = findAppleUpdateTemplate(task);
  if (!template) {
    console.error(`[Apple Update Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const policyName = template.name;

  try {
    const policies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
    if (findExistingByName(policies, policyName, (policy) => policy.name)) {
      console.log(`[Apple Update Task] Settings Catalog policy already exists, skipping: "${policyName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    // The targeted version template needs a target OS version and deadline from the admin.
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    if (unfilledPlaceholders.length > 0) {
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[Apple Update Task] Skipping "${policyName}" - ${reason}`);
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
    console.error(`[Apple Update Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
