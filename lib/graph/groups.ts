/**
 * Microsoft Graph API operations for Azure AD Groups
 */

import { GraphClient, type IsCreatedObject } from "./client";
import { getGraphEndpoint } from "./endpoints";
import { DeviceGroup } from "@/types/graph";
import { IMPORT_PREFIX, getImportPrefix, hasHydrationMarker, isRunVisibleName, isStrictPrefix, normalizeHydrationMarkerSeparator } from "@/lib/utils/hydrationMarker";
import { isRetryableError, isRunCancelledError } from "@/lib/utils/retry";

/** App ID of the Intune Provisioning Client. Its service principal must own the Autopilot device preparation group. */
export const INTUNE_PROVISIONING_CLIENT_APP_ID = "f1346770-5b25-470b-88bd-d5744ab7952c";

const CREATE_WITH_OWNER_REFUSED = [400, 403, 404];

function getStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

function getMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface GroupCreateInput {
  "@odata.type"?: string;
  displayName?: string;
  description?: string;
  membershipRule?: string;
  isStaticGroup?: boolean;
}

/**
 * Canonical create body builder for a group template or DeviceGroup.
 * A template without a membership rule is a static group. Always ensures the
 * hydration marker is present with the canonical " - " separator.
 */
export function buildGroupCreateBody(
  template: DeviceGroup | GroupCreateInput | Record<string, unknown>
): DeviceGroup {
  if ("@odata.type" in template && template["@odata.type"] === "#microsoft.graph.group") {
    const group = template as DeviceGroup;
    return {
      ...group,
      description: normalizeHydrationMarkerSeparator(group.description),
    };
  }
  const input = template as GroupCreateInput;
  const displayName = typeof input.displayName === "string" ? input.displayName : "";
  const rawDescription = typeof input.description === "string" ? input.description : "";
  const membershipRule = typeof input.membershipRule === "string" ? input.membershipRule : undefined;
  const isStaticGroup = input.isStaticGroup === true || !membershipRule;
  const base = {
    "@odata.type": "#microsoft.graph.group" as const,
    displayName,
    description: normalizeHydrationMarkerSeparator(rawDescription),
    mailEnabled: false,
    mailNickname: displayName.replace(/[^a-zA-Z0-9]/g, ""),
    securityEnabled: true,
  };
  return isStaticGroup
    ? { ...base, groupTypes: [] }
    : {
        ...base,
        groupTypes: ["DynamicMembership"],
        membershipRule,
        membershipRuleProcessingState: "On",
      };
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
  return client.post<DeviceGroup>("/groups", buildGroupCreateBody(group), "v1.0");
}

/**
 * Object ID of the Intune Provisioning Client service principal. When the tenant does not
 * have the service principal, it is created, as the PowerShell module does. When the create
 * fails or gives no ID, the service principal is read one more time, because it can exist
 * already (for example, a first read that did not show a new service principal). When that
 * read also does not find it, the create error is thrown.
 */
export async function getProvisioningClientServicePrincipalId(client: GraphClient): Promise<string> {
  const filter = encodeURIComponent(`appId eq '${INTUNE_PROVISIONING_CLIENT_APP_ID}'`);
  const readId = async () =>
    (await client.getCollection<{ id: string }>(`/servicePrincipals?$filter=${filter}&$select=id`, "v1.0"))[0]?.id;

  const existingId = await readId();
  if (existingId) return existingId;

  let createError: unknown;
  try {
    const created = await client.post<{ id?: string }>("/servicePrincipals", { appId: INTUNE_PROVISIONING_CLIENT_APP_ID }, "v1.0");
    if (created.id) return created.id;
    createError = new Error("Graph returned no ID for the new service principal.");
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    createError = error;
  }

  const foundId = await readId().catch((readError: unknown) => {
    if (isRunCancelledError(readError)) throw readError;
    return undefined;
  });
  if (foundId) return foundId;
  throw createError;
}

/** A group found after a lost create is the run's own only when it has the run prefix and the hydration marker. */
const isCreatedGroup: IsCreatedObject = (object) =>
  typeof object.displayName === "string" &&
  isRunVisibleName(object.displayName) &&
  typeof object.description === "string" &&
  hasHydrationMarker(object.description);

/** Add the owner to the group. Returns the error message when the owner was not added. */
async function addOwner(client: GraphClient, groupId: string, ownerUrl: string): Promise<string | undefined> {
  try {
    await client.postAction(`/groups/${groupId}/owners/$ref`, { "@odata.id": ownerUrl }, "v1.0", isOwnerAddRetryable);
    return undefined;
  } catch (error) {
    // A repeated request gets this 400 when an earlier attempt added the owner.
    if (getStatus(error) === 400 && /already exist/i.test(getMessage(error))) return undefined;
    return getMessage(error);
  }
}

/**
 * Add the owner to a group found after a lost create, unless the group has it. Nothing proves
 * that Graph applied the owners@odata.bind of the lost request. When the owner list cannot be
 * read, the owner is added (a second add is answered with "already exist").
 */
async function ensureOwner(client: GraphClient, groupId: string, servicePrincipalId: string, ownerUrl: string): Promise<string | undefined> {
  try {
    // Graph v1.0 does not list service principals as group owners; beta does.
    const owners = await client.getCollection<{ id?: string }>(`/groups/${groupId}/owners?$select=id`, "beta");
    if (owners.some((owner) => owner.id === servicePrincipalId)) return undefined;
  } catch (error) {
    if (isRunCancelledError(error)) return getMessage(error);
    console.warn(`[Groups] Could not read the owners of group ${groupId}. Adding the owner.`, error);
  }
  return addOwner(client, groupId, ownerUrl);
}

/**
 * Create a group with a service principal as an owner. The owner is set in the create request
 * (owners@odata.bind), because Graph can answer 404 for some seconds to an owner request for a new group.
 * When the response of that request is lost and the client finds the group, the owner list of
 * the group is checked and the owner is added when it is missing.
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
  const groupBody = buildGroupCreateBody(group);
  const ownerUrl = `${getGraphEndpoint()}/v1.0/servicePrincipals/${servicePrincipalId}`;

  try {
    const { object, recovered } = await client.postCreate<DeviceGroup>(
      "/groups",
      { ...groupBody, "owners@odata.bind": [ownerUrl] },
      "v1.0",
      isCreatedGroup
    );
    if (!recovered) return { group: object };
    if (!object.id) return { group: object, ownerError: "Graph returned no ID for the created group." };
    const ownerError = await ensureOwner(client, object.id, servicePrincipalId, ownerUrl);
    return ownerError !== undefined ? { group: object, ownerError } : { group: object };
  } catch (error) {
    if (!CREATE_WITH_OWNER_REFUSED.includes(getStatus(error) ?? 0)) throw error;
    console.warn(`[Groups] Create with owner refused for "${groupBody.displayName}". Creating the group without the owner.`, error);
  }

  const created = await client.post<DeviceGroup>("/groups", groupBody, "v1.0", isCreatedGroup);
  if (!created.id) return { group: created, ownerError: "Graph returned no ID for the created group." };
  const ownerError = await addOwner(client, created.id, ownerUrl);
  return ownerError !== undefined ? { group: created, ownerError } : { group: created };
}
