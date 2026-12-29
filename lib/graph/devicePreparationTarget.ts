/**
 * The device group of a Windows Autopilot device preparation policy (enrollment time grouping).
 * Intune adds a device to this group during enrollment. Without it, the policy does not work.
 */

import type { DeviceGroup } from "@/types/graph";
import { addImportPrefix, namesMatch } from "@/lib/utils/hydrationMarker";
import { RunCancelledError, isRetryableError } from "@/lib/utils/retry";
import { isNotFoundError, type GraphClient } from "./client";

const USER_DRIVEN_POLICY_NAME = "Windows Autopilot device preparation - User Driven";
const DEVICE_PREPARATION_GROUP_NAME = "Windows Autopilot device preparation";

interface TargetValidationStatus {
  targetId?: string | null;
  targetValidationErrorCode?: string | null;
  validationSucceeded?: boolean | null;
}

interface TargetResult {
  validationSucceeded?: boolean | null;
  enrollmentTimeDeviceMembershipTargetValidationStatuses?: TargetValidationStatus[] | null;
  enrollmentTimeDeviceMembershipTargets?: Array<{ targetId?: string | null }> | null;
}

/** Graph can return the result itself, or the result (or a list of results) in `value`. */
function getTargetResults(response: unknown): TargetResult[] {
  if (!response || typeof response !== "object") return [];
  const payload = (response as { value?: unknown }).value ?? response;
  return (Array.isArray(payload) ? payload : [payload]).filter(
    (result): result is TargetResult => Boolean(result) && typeof result === "object"
  );
}

const getStatuses = (result: TargetResult) => result.enrollmentTimeDeviceMembershipTargetValidationStatuses ?? [];

function targetPath(policyId: string, action: "retrieve" | "set"): string {
  return `/deviceManagement/configurationPolicies('${policyId}')/${action}EnrollmentTimeDeviceMembershipTarget`;
}

/** Name of the group that the policy needs, or undefined for a policy that the kit does not link. */
export function getDevicePreparationGroupName(policyName: string): string | undefined {
  return policyName.toLowerCase() === addImportPrefix(USER_DRIVEN_POLICY_NAME).toLowerCase()
    ? addImportPrefix(DEVICE_PREPARATION_GROUP_NAME)
    : undefined;
}

/**
 * Find the group: first in the groups that the run knows (a group that the run created a moment
 * ago can be missing from a Graph search), then in the tenant.
 */
export async function findDevicePreparationGroup(
  client: GraphClient,
  groupName: string,
  knownGroups: DeviceGroup[] = []
): Promise<DeviceGroup | undefined> {
  const isMatch = (group: DeviceGroup) => Boolean(group.id) && namesMatch(group.displayName, groupName);
  const known = knownGroups.find(isMatch);
  if (known) return known;
  const filter = encodeURIComponent(`displayName eq '${groupName.replaceAll("'", "''")}'`);
  return (await client.getCollection<DeviceGroup>(`/groups?$filter=${filter}&$select=id,displayName`, "v1.0")).find(isMatch);
}

/**
 * True when the policy has a valid group, also one that an administrator selected.
 * This is a GET: Graph refuses the POST that the Microsoft documentation shows.
 */
export async function hasValidDevicePreparationTarget(client: GraphClient, policyId: string): Promise<boolean> {
  const results = getTargetResults(await client.get<unknown>(targetPath(policyId, "retrieve")));
  if (results.some((result) => result.validationSucceeded === false)) return false;
  const statuses = results.flatMap(getStatuses);
  if (statuses.length > 0) return statuses.some((status) => Boolean(status.targetId) && status.validationSucceeded !== false);
  return results.some((result) => result.enrollmentTimeDeviceMembershipTargets?.some((target) => Boolean(target.targetId)));
}

/**
 * Validation errors that a new group gives until it, and its owner, have replicated to Intune.
 * Graph sends them in a 200 response, so the retry rule of the client does not see them.
 */
const REPLICATION_ERROR_CODES = new Set(["securityGroupNotFound", "firstPartyAppNotAnOwner"]);

/** Waits before each retry of a group that Intune does not know yet: 2 minutes in total. */
const REPLICATION_DELAYS_MS = [5_000, 10_000, 15_000, 30_000, 30_000, 30_000];

/** Send the group one time. Returns the validation error codes, or undefined when Intune accepted the group. */
async function trySetTarget(client: GraphClient, policyId: string, groupId: string): Promise<string[] | undefined> {
  // Setting the same group again has the same result. Graph can answer 404 for a new policy or group for some seconds.
  const response = await client.postAction<unknown>(
    targetPath(policyId, "set"),
    { enrollmentTimeDeviceMembershipTargets: [{ targetType: "staticSecurityGroup", targetId: groupId }] },
    "beta",
    (error) => isNotFoundError(error) || isRetryableError(error)
  );
  const results = getTargetResults(response);
  const failed = results.flatMap(getStatuses).filter((status) => status.validationSucceeded === false);
  if (failed.length === 0 && !results.some((result) => result.validationSucceeded === false)) return undefined;
  return failed.flatMap((status) => status.targetValidationErrorCode || []);
}

/**
 * Set the group of the policy. A group that Intune does not know yet is sent again after a wait.
 * Throws when Graph refuses the request, Intune does not accept the group, or the run is cancelled.
 */
export async function setDevicePreparationTarget(
  client: GraphClient,
  policyId: string,
  groupId: string,
  onWait?: (delayMs: number) => void
): Promise<void> {
  let codes = await trySetTarget(client, policyId, groupId);
  for (const delayMs of REPLICATION_DELAYS_MS) {
    if (!codes?.length || !codes.every((code) => REPLICATION_ERROR_CODES.has(code))) break;
    onWait?.(delayMs);
    if ((await client.wait(delayMs)) === "cancelled") throw new RunCancelledError();
    codes = await trySetTarget(client, policyId, groupId);
  }
  if (codes) throw new Error(`Intune did not accept the group: ${codes.join(", ") || "target validation failed"}`);
}
