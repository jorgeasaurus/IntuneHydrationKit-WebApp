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

/** Return a copy of the device filter with the hydration marker in its description. */
export function buildFilterCreateBody(filter: DeviceFilter): DeviceFilter {
  return {
    ...filter,
    description: addHydrationMarker(filter.description),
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
