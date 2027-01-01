/**
 * Compliance Task Executor
 * Handles create and delete operations for Intune compliance policies
 */

import { HydrationTask } from "@/types/hydration";
import { CompliancePolicy } from "@/types/graph";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { createCompliancePolicy } from "@/lib/graph/compliance";
import { createV2CompliancePolicy } from "../policyCreators";
import { requireTenantCache } from "../utils";
import { isRunCancelledError } from "@/lib/utils/retry";
import { namesMatchIgnoringImportPrefix } from "../existingObjects";
import { getGraphErrorInfo } from "../graphError";
import { getCachedTemplates, ComplianceTemplate } from "@/lib/templates/loader";

type V2ComplianceTemplate = ComplianceTemplate & {
  name?: string;
  platforms?: string;
  technologies?: string;
};


/** A V2 (Settings Catalog) compliance template has platforms or technologies and no OData type. */
export function isV2ComplianceTemplate(
  template: ComplianceTemplate | CompliancePolicy
): template is V2ComplianceTemplate {
  return !template["@odata.type"] && ("platforms" in template || "technologies" in template);
}

/**
 * Execute a compliance policy task (create or delete)
 */
export async function executeComplianceTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver, so the sequential and parallel paths give the same outcome.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  const { client, operationMode: mode, isPreview } = context;
  const requestedName = task.itemName;

  // Templates are loaded from the bundled JSON files before execution.
  let template: ComplianceTemplate | CompliancePolicy | undefined;
  const cachedCompliance = getCachedTemplates("compliance");
  if (cachedCompliance && Array.isArray(cachedCompliance)) {
    template = (cachedCompliance as ComplianceTemplate[]).find((c) =>
      namesMatchIgnoringImportPrefix(c.displayName, requestedName)
    );
  }

  if (mode === "create") {
    if (!template) {
      return { task, success: false, skipped: false, error: "Template not found" };
    }

    if (isV2ComplianceTemplate(template)) {
      const v2CompliancePolicies = requireTenantCache(context, "cachedV2CompliancePolicies");
      const exists = v2CompliancePolicies.some((policy) => namesMatchIgnoringImportPrefix(policy.name, template.displayName));
      if (exists) {
        return {
          task,
          success: true,
          skipped: true,
          skipKind: "noOp",
          error: "Already exists",
        };
      }

      if (isPreview) {
        return { task, success: true, skipped: false };
      }

      const created = await createV2CompliancePolicy(client, template as Record<string, unknown>);
      v2CompliancePolicies.push({
        id: created.id,
        name: template.displayName,
        description: template.description,
      });

      return {
        task,
        success: true,
        skipped: false,
        ...(created.id !== undefined ? { createdId: created.id } : {}),
      };
    }

    // Check if policy already exists
    const compliancePolicies = requireTenantCache(context, "cachedCompliancePolicies");
    const exists = compliancePolicies.some((policy) => namesMatchIgnoringImportPrefix(policy.displayName, template.displayName));
    if (exists) {
      return {
        task,
        success: true,
        skipped: true,
        skipKind: "noOp",
        error: "Already exists",
      };
    }

    // Preview mode - would create
    if (isPreview) {
      return { task, success: true, skipped: false };
    }

    // Create the policy; GraphClient.postCreate handles unknown-outcome (5xx/network) verification.
    try {
      const created = await createCompliancePolicy(client, template as CompliancePolicy);
      compliancePolicies.push({ id: created.id ?? "", displayName: template.displayName, description: template.description });
      return {
        task,
        success: true,
        skipped: false,
        ...(created.id !== undefined ? { createdId: created.id } : {}),
      };
    } catch (error) {
      if (isRunCancelledError(error)) throw error;
      const errorMessage = error instanceof Error ? error.message : String(error);

      return {
        task,
        success: false,
        skipped: false,
        error: errorMessage,
        ...getGraphErrorInfo(error),
      };
    }
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
