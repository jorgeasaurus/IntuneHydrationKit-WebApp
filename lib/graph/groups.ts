/**
 * Microsoft Graph API operations for Azure AD Groups
 */

import { GraphClient } from "./client";
import { getGraphEndpoint } from "./endpoints";
import { DeviceGroup } from "@/types/graph";
import { HYDRATION_MARKER, IMPORT_PREFIX, getImportPrefix, hasHydrationMarker, isStrictPrefix } from "@/lib/utils/hydrationMarker";
import { isRetryableError } from "@/lib/utils/retry";

/** App ID of the Intune Provisioning Client. Its service principal must own the Autopilot device preparation group. */
export const INTUNE_PROVISIONING_CLIENT_APP_ID = "f1346770-5b25-470b-88bd-d5744ab7952c";

const CREATE_WITH_OWNER_REFUSED = [400, 403, 404];

function getStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

function getMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Add the hydration marker to the description of a group that does not have it. */
function ensureHydrationMarker(group: DeviceGroup): void {
  if (!hasHydrationMarker(group.description)) {
    group.description = `${group.description || ""} ${HYDRATION_MARKER}`.trim();
  }
}

/** Graph can answer 404 for a group that it created a moment ago, so 404 is retried with the default rule. */
function isOwnerAddRetryable(error: unknown): boolean {
  return getStatus(error) === 404 || isRetryableError(error);
}

/**
 * Get all groups created by or relevant to this tool.
 * Fetches groups with [IHD] prefix, "Intune - " prefix, and "Entra - " prefix
 * to support duplicate detection for both new and legacy naming conventions.
 * In strict prefix mode only groups with the run prefix are fetched.
 */
export async function getIntuneGroups(client: GraphClient): Promise<DeviceGroup[]> {
  const filter = isStrictPrefix()
    ? `startswith(displayName,'${getImportPrefix()}')`
    : `startswith(displayName,'${IMPORT_PREFIX}') or startswith(displayName,'Intune - ') or startswith(displayName,'Entra - ')`;
  return client.getCollection<DeviceGroup>(`/groups?$filter=${encodeURIComponent(filter)}&$select=id,displayName,description,membershipRule`);
}

/**
 * Create a new dynamic group
 */
export async function createGroup(
  client: GraphClient,
  group: DeviceGroup
): Promise<DeviceGroup> {
  ensureHydrationMarker(group);

  return client.post<DeviceGroup>("/groups", group);
}

/**
 * Object ID of the Intune Provisioning Client service principal. When the tenant does not
 * have the service principal, it is created, as the PowerShell module does.
 */
export async function getProvisioningClientServicePrincipalId(client: GraphClient): Promise<string> {
  const filter = encodeURIComponent(`appId eq '${INTUNE_PROVISIONING_CLIENT_APP_ID}'`);
  const [existing] = await client.getCollection<{ id: string }>(`/servicePrincipals?$filter=${filter}&$select=id`, "v1.0");
  if (existing?.id) return existing.id;

  const created = await client.post<{ id?: string }>("/servicePrincipals", { appId: INTUNE_PROVISIONING_CLIENT_APP_ID }, "v1.0");
  if (!created.id) throw new Error("Graph returned no ID for the new service principal.");
  return created.id;
}

/**
 * Create a group with a service principal as an owner. The owner is set in the create request
 * (owners@odata.bind), because Graph can answer 404 for some seconds to an owner request for a new group.
 * When Graph refuses that request with 400, 403 or 404, no group exists: the group is created
 * without the owner, and the owner is added afterwards. Other errors are thrown and no second
 * create is sent. After the group exists, the function does not throw: `ownerError` tells that
 * the owner was not added.
 */
export async function createGroupWithServicePrincipalOwner(
  client: GraphClient,
  group: DeviceGroup,
  servicePrincipalId: string
): Promise<{ group: DeviceGroup; ownerError?: string }> {
  ensureHydrationMarker(group);
  const ownerUrl = `${getGraphEndpoint()}/v1.0/servicePrincipals/${servicePrincipalId}`;

  try {
    return { group: await client.post<DeviceGroup>("/groups", { ...group, "owners@odata.bind": [ownerUrl] }, "v1.0") };
  } catch (error) {
    if (!CREATE_WITH_OWNER_REFUSED.includes(getStatus(error) ?? 0)) throw error;
    console.warn(`[Groups] Create with owner refused for "${group.displayName}". Creating the group without the owner.`, error);
  }

  const created = await client.post<DeviceGroup>("/groups", group, "v1.0");
  try {
    await client.postAction(`/groups/${created.id}/owners/$ref`, { "@odata.id": ownerUrl }, "v1.0", isOwnerAddRetryable);
  } catch (error) {
    // A repeated request gets this 400 when an earlier attempt added the owner.
    if (getStatus(error) === 400 && /already exist/i.test(getMessage(error))) return { group: created };
    return { group: created, ownerError: getMessage(error) };
  }
  return { group: created };
}
