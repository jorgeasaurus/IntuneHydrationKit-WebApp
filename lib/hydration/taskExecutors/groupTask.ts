/**
 * Group Task Executor
 * Handles create and delete operations for Entra ID groups
 */

import { HydrationTask } from "@/types/hydration";
import { DeviceGroup } from "@/types/graph";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { requireTenantCache } from "../utils";
import { buildGroupCreateBody, findExistingGroup } from "../existingObjects";
import { updateExistingObject } from "../updateResolver";
import {
  createGroup,
  createGroupWithServicePrincipalOwner,
  getProvisioningClientServicePrincipalId,
} from "@/lib/graph/groups";
import { getCachedTemplates, GroupTemplate } from "@/lib/templates/loader";
import { isRunCancelledError } from "@/lib/utils/retry";

/**
 * The service principal that owns the Autopilot device preparation group. The first group that
 * needs it reads (or creates) it. The result, also a failure, is kept for the run.
 */
async function resolveGroupOwner(context: ExecutionContext): Promise<NonNullable<ExecutionContext["groupOwnerServicePrincipal"]>> {
  context.groupOwnerServicePrincipal ??= await getProvisioningClientServicePrincipalId(context.client).then(
    (id) => ({ id }),
    (error: unknown) => {
      if (isRunCancelledError(error)) throw error;
      return { error: error instanceof Error ? error.message : String(error) };
    }
  );
  return context.groupOwnerServicePrincipal;
}

/** Create the group. A group that needs the service principal owner gets a warning when the owner is not set. */
async function createGroupFromTemplate(
  template: GroupTemplate | DeviceGroup,
  context: ExecutionContext
): Promise<{ group: DeviceGroup; warning?: string }> {
  const body = buildGroupCreateBody(template);
  if (!("requiresServicePrincipalOwner" in template) || !template.requiresServicePrincipalOwner) {
    return { group: await createGroup(context.client, body) };
  }

  const owner = await resolveGroupOwner(context);
  if ("error" in owner) {
    return {
      group: await createGroup(context.client, body),
      warning:
        "Created without the service principal owner. The Intune Provisioning Client service principal " +
        `is not available: ${owner.error}`,
    };
  }
  const { group, ownerError } = await createGroupWithServicePrincipalOwner(context.client, body, owner.id);
  return {
    group,
    warning: ownerError ? `Created, but the service principal owner was not added: ${ownerError}` : undefined,
  };
}

/**
 * Execute a group task (create or delete)
 */
export async function executeGroupTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver, so the sequential and parallel paths give the same outcome.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  const { operationMode: mode, isPreview } = context;

  // Templates are loaded from the bundled JSON files before execution.
  let template: GroupTemplate | DeviceGroup | undefined;
  const cachedGroups = getCachedTemplates("groups");

  if (cachedGroups && Array.isArray(cachedGroups)) {
    template = (cachedGroups as GroupTemplate[]).find((g) => g.displayName === task.itemName);
  }

  if (!template) {
    return { task, success: false, skipped: false, error: `Template not found for ${task.itemName}` };
  }

  if (mode === "create") {
    // Check if group already exists using pre-fetched cache (match with or without [IHD] prefix)
    const existingGroup = findExistingGroup(requireTenantCache(context, "cachedIntuneGroups"), template.displayName);

    if (existingGroup) {
      if (context.updateExisting) return updateExistingObject(task, context);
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

    const { group: created, warning } = await createGroupFromTemplate(template, context);

    // Add the newly created group to the cache
    if (context.cachedIntuneGroups) {
      context.cachedIntuneGroups.push(created);
    }

    return {
      task,
      success: true,
      skipped: false,
      createdId: created.id,
      warning,
    };
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
