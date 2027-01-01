import { describe, expect, it, vi } from "vitest";
import type { GraphClient, IsCreatedObject } from "@/lib/graph/client";
import {
  createGroup,
  createGroupWithServicePrincipalOwner,
  getIntuneGroups,
} from "@/lib/graph/groups";
import { HYDRATION_MARKER, HYDRATION_MARKER_LEGACY } from "@/lib/utils/hydrationMarker";
import type { DeviceGroup } from "@/types/graph";

function makeGroup(overrides: Partial<DeviceGroup> = {}): DeviceGroup {
  return {
    "@odata.type": "#microsoft.graph.group",
    id: "group-id",
    displayName: "[IHD] Test Group",
    description: HYDRATION_MARKER,
    groupTypes: ["DynamicMembership"],
    mailEnabled: false,
    mailNickname: "test-group",
    securityEnabled: true,
    membershipRule: '(device.deviceOSType -eq "Windows")',
    membershipRuleProcessingState: "On",
    ...overrides,
  };
}

describe("graph/groups", () => {
  it("gets prefixed Intune groups through the expected collection query", async () => {
    const getCollection = vi.fn().mockResolvedValue([makeGroup({ id: "intune-1" })]);
    const client = { getCollection } as unknown as GraphClient;

    await expect(getIntuneGroups(client)).resolves.toEqual([makeGroup({ id: "intune-1" })]);

    expect(getCollection).toHaveBeenCalledWith(
      `/groups?$filter=${encodeURIComponent(
        "startswith(displayName,'[IHD] ') or startswith(displayName,'Intune - ') or startswith(displayName,'Entra - ')"
      )}&$select=id,displayName,description,membershipRule`
    );
  });

  it("creates groups with the shared hyphen separator, normalizes a trailing loader space separator, and keeps legacy markers unchanged", async () => {
    const post = vi.fn().mockResolvedValue(makeGroup({ id: "created" }));
    const client = { post } as unknown as GraphClient;
    const withoutMarker = makeGroup({ description: "Existing description" });
    const withSpaceMarker = makeGroup({ description: `Already tagged ${HYDRATION_MARKER}` });
    const withHyphenMarker = makeGroup({ description: `Already tagged - ${HYDRATION_MARKER}` });
    const withLegacyMarker = makeGroup({ description: `Legacy ${HYDRATION_MARKER_LEGACY}` });

    await createGroup(client, withoutMarker);
    await createGroup(client, withSpaceMarker);
    await createGroup(client, withHyphenMarker);
    await createGroup(client, withLegacyMarker);

    expect(post).toHaveBeenNthCalledWith(
      1,
      "/groups",
      expect.objectContaining({ description: `Existing description - ${HYDRATION_MARKER}` }),
      "v1.0"
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/groups",
      expect.objectContaining({ description: `Already tagged - ${HYDRATION_MARKER}` }),
      "v1.0"
    );
    expect(post).toHaveBeenNthCalledWith(
      3,
      "/groups",
      expect.objectContaining({ description: `Already tagged - ${HYDRATION_MARKER}` }),
      "v1.0"
    );
    expect(post).toHaveBeenNthCalledWith(
      4,
      "/groups",
      expect.objectContaining({ description: `Legacy ${HYDRATION_MARKER_LEGACY}` }),
      "v1.0"
    );
  });

  it("sets only the hydration marker when the group description is empty or missing", async () => {
    const post = vi.fn().mockResolvedValue(makeGroup({ id: "created" }));
    const client = { post } as unknown as GraphClient;

    await createGroup(client, makeGroup({ description: "" }));
    await createGroup(client, makeGroup({ description: undefined }));

    expect(post).toHaveBeenNthCalledWith(
      1,
      "/groups",
      expect.objectContaining({ description: HYDRATION_MARKER }),
      "v1.0"
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/groups",
      expect.objectContaining({ description: HYDRATION_MARKER }),
      "v1.0"
    );
  });

  it("sends the shared hyphen separator through createGroupWithServicePrincipalOwner", async () => {
    const postCreate = vi.fn().mockResolvedValue({
      object: makeGroup({ id: "prep-group" }),
      recovered: false,
    });
    const client = { postCreate } as unknown as GraphClient;
    const group = makeGroup({
      displayName: "[IHD] Windows Autopilot device preparation",
      description: "Autopilot device preparation assignment group",
      groupTypes: [],
    });

    await createGroupWithServicePrincipalOwner(client, group, "sp-1");

    expect(postCreate).toHaveBeenCalledWith(
      "/groups",
      expect.objectContaining({
        description: `Autopilot device preparation assignment group - ${HYDRATION_MARKER}`,
        "owners@odata.bind": ["https://graph.microsoft.com/v1.0/servicePrincipals/sp-1"],
      }),
      "v1.0",
      expect.any(Function)
    );

    const isCreatedGroup = postCreate.mock.calls[0][3] as IsCreatedObject;
    expect(isCreatedGroup({ id: "found-1", displayName: group.displayName, description: `d ${HYDRATION_MARKER}` })).toBe(true);
    expect(isCreatedGroup({ id: "found-2", displayName: group.displayName, description: `d - ${HYDRATION_MARKER}` })).toBe(true);
    expect(isCreatedGroup({ id: "found-3", displayName: group.displayName, description: `d ${HYDRATION_MARKER_LEGACY}` })).toBe(true);
    expect(isCreatedGroup({ id: "found-4", displayName: group.displayName, description: "Made by hand" })).toBe(false);
  });

  it("normalizes a trailing loader space separator in createGroupWithServicePrincipalOwner", async () => {
    const postCreate = vi.fn().mockResolvedValue({
      object: makeGroup({ id: "prep-group" }),
      recovered: false,
    });
    const client = { postCreate } as unknown as GraphClient;
    const group = makeGroup({
      displayName: "[IHD] Windows Autopilot device preparation",
      description: `Autopilot device preparation assignment group ${HYDRATION_MARKER}`,
      groupTypes: [],
    });

    await createGroupWithServicePrincipalOwner(client, group, "sp-1");

    expect(postCreate).toHaveBeenCalledWith(
      "/groups",
      expect.objectContaining({
        description: `Autopilot device preparation assignment group - ${HYDRATION_MARKER}`,
        "owners@odata.bind": ["https://graph.microsoft.com/v1.0/servicePrincipals/sp-1"],
      }),
      "v1.0",
      expect.any(Function)
    );
  });

  it("sets only the marker in createGroupWithServicePrincipalOwner when the description is empty", async () => {
    const postCreate = vi.fn().mockResolvedValue({
      object: makeGroup({ id: "prep-group" }),
      recovered: false,
    });
    const client = { postCreate } as unknown as GraphClient;

    await createGroupWithServicePrincipalOwner(client, makeGroup({ description: "" }), "sp-1");

    expect(postCreate).toHaveBeenCalledWith(
      "/groups",
      expect.objectContaining({ description: HYDRATION_MARKER }),
      "v1.0",
      expect.any(Function)
    );
  });
});
