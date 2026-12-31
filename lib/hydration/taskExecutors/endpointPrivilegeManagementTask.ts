/**
 * Endpoint Privilege Management Task Executor
 * Handles create and delete operations for Windows Endpoint Privilege Management (EPM)
 * elevation settings and elevation rules policies. They are Settings Catalog policies
 * (/deviceManagement/configurationPolicies).
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { createSettingsCatalogPolicy } from "../policyCreators";
import { findTemplatePlaceholders, formatUnfilledPlaceholdersSkipReason } from "../templatePlaceholders";
import { LICENSE_SKIP_REASONS, findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type EndpointPrivilegeManagementTemplate } from "@/lib/templates/loader";
import { namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * Find the Endpoint Privilege Management template of a task, by file path or by name.
 */
export function findEndpointPrivilegeManagementTemplate(
  task: HydrationTask
): EndpointPrivilegeManagementTemplate | undefined {
  const templates = getCachedTemplates("endpointPrivilegeManagement") as
    | EndpointPrivilegeManagementTemplate[]
    | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined &&
        template._endpointPrivilegeManagementFilePath === task.templatePath) ||
      namesMatch(template.name, task.itemName)
  );
}

/**
 * Execute an Endpoint Privilege Management task (create or delete)
 */
export async function executeEndpointPrivilegeManagementTask(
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

  // The engine skips the create before dispatch (getLicenseSkipReason); this keeps the executor safe on its own.
  if (context.hasEndpointPrivilegeManagementLicense === false) {
    return {
      task,
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: LICENSE_SKIP_REASONS.endpointPrivilegeManagement,
    };
  }

  const template = findEndpointPrivilegeManagementTemplate(task);
  if (!template) {
    console.error(`[EPM Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const policyName = template.name;

  try {
    const policies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
    if (findExistingByName(policies, policyName, (policy) => policy.name)) {
      console.log(`[EPM Task] Settings Catalog policy already exists, skipping: "${policyName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    // Same rule as Import-IntuneBaseline: a template with an unfilled placeholder (such as
    // REPLACE_FILE_NAME or REPLACE_FILE_SHA256_HASH in the elevation rules template) is not sent.
    const unfilledPlaceholders = findTemplatePlaceholders(template);
    if (unfilledPlaceholders.length > 0) {
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`[EPM Task] Skipping "${policyName}" - ${reason}`);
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
    console.error(`[EPM Task] Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
