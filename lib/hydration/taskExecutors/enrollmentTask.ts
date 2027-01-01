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
  isDepEnrollmentProfile,
  listDepOnboardingSettings,
  DevicePreparationPolicySummary,
  EnrollmentProfile,
  NO_DEP_TOKEN_SKIP_REASON,
  NO_DEP_TOKEN_STATUS_MESSAGE,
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

async function resolveDepTokens(context: ExecutionContext): Promise<Array<{ id: string }>> {
  if (context.depOnboardingSettings && "tokens" in context.depOnboardingSettings) {
    return context.depOnboardingSettings.tokens;
  }
  if (context.depOnboardingSettings && "error" in context.depOnboardingSettings) {
    throw new Error(context.depOnboardingSettings.error);
  }
  try {
    const tokens = await listDepOnboardingSettings(context.client);
    context.depOnboardingSettings = { tokens };
    return tokens;
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const message = getMessage(error);
    context.depOnboardingSettings = { error: message };
    throw error;
  }
}

function skipMissingDepToken(task: HydrationTask, context: ExecutionContext): ExecutionResult {
  if (!context.depTokenSkipAnnounced) {
    context.depTokenSkipAnnounced = true;
    emitStatus(context, NO_DEP_TOKEN_STATUS_MESSAGE, "warning", "execute");
  }
  return { task, success: false, skipped: true, skipKind: "blocked", error: NO_DEP_TOKEN_SKIP_REASON };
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
    ...(policyId !== undefined ? { createdId: policyId } : {}),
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
    if (isDepEnrollmentProfile(template)) {
      const tokens = await resolveDepTokens(context);
      const primaryToken = tokens[0];
      if (!primaryToken) return skipMissingDepToken(task, context);
      if (await enrollmentProfileExists(client, template, tokens)) {
        return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
      }
      if (isPreview) {
        return { task, success: true, skipped: false };
      }
      const created = await createEnrollmentProfile(client, template, primaryToken.id);
      return {
      task,
      success: true,
      skipped: false,
      ...(created.id !== undefined ? { createdId: created.id } : {}),
    };
    }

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

    return {
      task,
      success: true,
      skipped: false,
      ...(created.id !== undefined ? { createdId: created.id } : {}),
    };
  }

  return { task, success: false, skipped: false, error: "Invalid operation mode" };
}
