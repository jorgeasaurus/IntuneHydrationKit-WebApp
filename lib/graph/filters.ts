/**
 * Microsoft Graph API operations for device assignment filters
 */

import { GraphClient } from "./client";
import { DeviceFilter } from "@/types/graph";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";

/**
 * Get all device filters in the tenant
 */
export async function getAllFilters(client: GraphClient): Promise<DeviceFilter[]> {
  return client.getCollection<DeviceFilter>(
    "/deviceManagement/assignmentFilters?$select=id,displayName,description,platform,rule"
  );
}

export interface FilterCreateInput {
  "@odata.type"?: string;
  displayName?: string;
  description?: string;
  platform?: DeviceFilter["platform"];
  rule?: string;
}

/**
 * Canonical create body builder for a device filter template or DeviceFilter.
 * Always ensures the hydration marker is present in the description.
 */
export function buildFilterCreateBody(
  template: DeviceFilter | FilterCreateInput | Record<string, unknown>
): DeviceFilter {
  if (
    "@odata.type" in template &&
    template["@odata.type"] === "#microsoft.graph.deviceAndAppManagementAssignmentFilter"
  ) {
    const filter = template as DeviceFilter;
    return {
      ...filter,
      description: addHydrationMarker(filter.description),
    };
  }
  const input = template as FilterCreateInput;
  return {
    "@odata.type": "#microsoft.graph.deviceAndAppManagementAssignmentFilter",
    displayName: typeof input.displayName === "string" ? input.displayName : "",
    description: addHydrationMarker(typeof input.description === "string" ? input.description : undefined),
    platform: input.platform as DeviceFilter["platform"],
    rule: typeof input.rule === "string" ? input.rule : "",
  };
}

/**
 * Create a new device filter
 */
export async function createFilter(
  client: GraphClient,
  filter: DeviceFilter
): Promise<DeviceFilter> {
  return client.post<DeviceFilter>("/deviceManagement/assignmentFilters", buildFilterCreateBody(filter));
}
