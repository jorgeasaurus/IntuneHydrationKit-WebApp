/**
 * Enrollment Task Executor
 * Handles create and delete operations for Autopilot Deployment Profiles and ESP configurations
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import {
  createEnrollmentProfile,
  enrollmentProfileExists,
  findDevicePreparationPolicyByName,
  getEnrollmentProfileType,
  getEnrollmentProfileName,
  DevicePreparationPolicySummary,
  EnrollmentProfile,
} from "@/lib/graph/enrollment";
import {
  findDevicePreparationGroup,
  getDevicePreparationGroupName,
  hasValidDevicePreparationTarget,
  setDevicePreparationTarget,
} from "@/lib/graph/devicePreparationTarget";
import { getCachedTemplates } from "@/lib/templates/loader";
import { hasHydrationMarker, isRunVisibleName } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";
import { getGraphErrorInfo } from "../graphError";
import { emitStatus, hasODataUnsafeChars } from "../utils";

function findEnrollmentTemplate(itemName: string): EnrollmentProfile | undefined {
  const cached = getCachedTemplates("enrollment");
  if (!cached || !Array.isArray(cached)) return undefined;

  return (cached as EnrollmentProfile[]).find((e) => {
    const name = getEnrollmentProfileName(e);
    return name === itemName;
  });
}

function getMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Skip an existing device preparation policy. The run never changes it: the review step promises
 * that assignments of existing objects stay as they are. A kit policy without a valid group gets a
 * warning, because it does not work.
 */
async function skipExistingDevicePreparation(
  task: HydrationTask,
  context: ExecutionContext,
  policy: DevicePreparationPolicySummary,
  profileName: string
): Promise<ExecutionResult> {
  const result: ExecutionResult = { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  const groupName = getDevicePreparationGroupName(profileName);
  if (!groupName || !hasHydrationMarker(policy.description)) return result;
  try {
    if (await hasValidDevicePreparationTarget(context.client, policy.id)) return result;
    return {
      ...result,
      warning: `The policy has no valid device group, so it does not work. Select the group "${groupName}" in the policy in the Intune admin center.`,
    };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    return { ...result, warning: `The device group of the policy could not be checked: ${getMessage(error)}` };
  }
}

/** Link the device preparation group to the policy that the task created. The policy exists, so a failure keeps its ID. */
async function linkDevicePreparationGroup(
  task: HydrationTask,
  context: ExecutionContext,
  policyId: string | undefined,
  groupName: string
): Promise<ExecutionResult> {
  const fail = (reason: string, error?: unknown): ExecutionResult => ({
    task,
    success: false,
    skipped: false,
    createdId: policyId,
    error: `Policy created, but ${reason}`,
    ...getGraphErrorInfo(error),
  });
  if (!policyId) return fail(`Graph returned no ID, so group "${groupName}" was not assigned`);
  try {
    const group = await findDevicePreparationGroup(context.client, groupName, context.cachedIntuneGroups);
    if (!group?.id) return fail(`device preparation group "${groupName}" was not found for assignment`);
    await setDevicePreparationTarget(context.client, policyId, group.id, (delayMs) =>
      emitStatus(context, `Intune does not know the new group "${groupName}" yet. Trying again in ${delayMs / 1000} seconds...`, "progress", "execute")
    );
  } catch (error) {
    // Also for a cancelled run: a cancelled task would hide that the policy exists.
    return fail(`failed to assign group "${groupName}": ${getMessage(error)}`, error);
  }
  return { task, success: true, skipped: false, createdId: policyId };
}

export async function executeEnrollmentTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver, so the sequential and parallel paths give the same outcome.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  const { client, operationMode: mode, isPreview } = context;

  const template = findEnrollmentTemplate(task.itemName);
  if (!template) {
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const profileType = getEnrollmentProfileType(template);
  const profileName = getEnrollmentProfileName(template) || task.itemName;

  if (mode === "create") {
    if (profileType === "devicePreparation") {
      const normalizedProfileName = profileName.toLowerCase().trim();
      let settingsCatalogPolicies = context.cachedSettingsCatalogPolicies;

      if (
        (!settingsCatalogPolicies || settingsCatalogPolicies.length === 0) &&
        hasODataUnsafeChars(profileName)
      ) {
        settingsCatalogPolicies = (
          await client.getCollection<{ id: string; name: string; description?: string }>(
            "/deviceManagement/configurationPolicies?$select=id,name,description"
          )
        ).filter((policy) => isRunVisibleName(policy.name));
        context.cachedSettingsCatalogPolicies = settingsCatalogPolicies;
      }

      const existingProfile = settingsCatalogPolicies?.find(
        (policy) => policy.name?.toLowerCase().trim() === normalizedProfileName
      );

      const existingPolicy = existingProfile ?? (await findDevicePreparationPolicyByName(client, profileName));
      if (existingPolicy) return skipExistingDevicePreparation(task, context, existingPolicy, profileName);
    } else if (await enrollmentProfileExists(client, template)) {
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }
    if (isPreview) {
      return { task, success: true, skipped: false };
    }
    const created = await createEnrollmentProfile(client, template);

    if (profileType === "devicePreparation" && context.cachedSettingsCatalogPolicies && created.id) {
      context.cachedSettingsCatalogPolicies.push({
        id: created.id,
        name: profileName,
        description: "",
      });
    }

    const groupName = profileType === "devicePreparation" ? getDevicePreparationGroupName(profileName) : undefined;
    if (groupName) return linkDevicePreparationGroup(task, context, created.id, groupName);

    return { task, success: true, skipped: false, createdId: created.id };
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
