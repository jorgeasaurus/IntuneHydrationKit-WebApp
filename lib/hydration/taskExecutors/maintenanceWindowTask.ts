/**
 * Windows Maintenance Window Task Executor
 * Handles create and delete operations for the Windows update maintenance window policies.
 * They are Settings Catalog policies (/deviceManagement/configurationPolicies).
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { createSettingsCatalogPolicy } from "../policyCreators";
import { findTemplatePlaceholders, formatUnfilledPlaceholdersSkipReason } from "../templatePlaceholders";
import { findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type MaintenanceWindowTemplate } from "@/lib/templates/loader";
import { namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * Find the Windows maintenance window template of a task, by file path or by name.
 */
export function findMaintenanceWindowTemplate(task: HydrationTask): MaintenanceWindowTemplate | undefined {
  const templates = getCachedTemplates("maintenanceWindows") as MaintenanceWindowTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._maintenanceWindowFilePath === task.templatePath) ||
      namesMatch(template.name, task.itemName)
  );
}

/**
 * Execute a Windows maintenance window task (create or delete)
 */
export async function executeMaintenanceWindowTask(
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

  const template = findMaintenanceWindowTemplate(task);
  if (!template) {
    console.error(`[Maintenance Window Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const policyName = template.name;

  try {
    const policies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
    if (findExistingByName(policies, policyName, (policy) => policy.name)) {
      console.log(`[Maintenance Window Task] Settings Catalog policy already exists, skipping: "${policyName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    // Same rule as Import-IntuneBaseline: a template with an unfilled placeholder is not sent.
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    if (unfilledPlaceholders.length > 0) {
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[Maintenance Window Task] Skipping "${policyName}" - ${reason}`);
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
    console.error(`[Maintenance Window Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
