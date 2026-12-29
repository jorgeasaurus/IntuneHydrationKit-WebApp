import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionContext } from "@/lib/hydration/types";
import type { DeviceGroup } from "@/types/graph";
import type { HydrationTask } from "@/types/hydration";

const { mockGetCachedTemplates } = vi.hoisted(() => ({
  mockGetCachedTemplates: vi.fn(),
}));

vi.mock("@/lib/templates/loader", () => ({
  getCachedTemplates: mockGetCachedTemplates,
}));

import { executeEnrollmentTask } from "@/lib/hydration/taskExecutors/enrollmentTask";

describe("executeEnrollmentTask", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips recreating device preparation profiles when an OData-unsafe cached policy already exists", async () => {
    const profileName = "[IHD] Windows Autopilot device preparation - User Driven";

    mockGetCachedTemplates.mockReturnValue([
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationPolicy",
        technologies: "enrollment",
        name: profileName,
        description: "Imported by Intune Hydration Kit",
      },
    ]);

    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue({ id: "new-profile-id" }),
      delete: vi.fn(),
      getCollection: vi.fn(),
    } as unknown as ExecutionContext["client"];

    const task: HydrationTask = {
      id: "enrollment-rerun",
      category: "enrollment",
      operation: "create",
      itemName: profileName,
      status: "pending",
    };

    const context: ExecutionContext = {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      cachedSettingsCatalogPolicies: [
        {
          id: "existing-profile-id",
          name: profileName,
          description: "Imported by Intune Hydration Kit",
        },
      ],
    };

    const result = await executeEnrollmentTask(task, context);

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      error: "Already exists",
    });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fetches settings catalog policies for OData-unsafe device preparation profiles and skips duplicates", async () => {
    const profileName = "[IHD] Windows Autopilot device preparation - User Driven";

    mockGetCachedTemplates.mockReturnValue([
      {
        "@odata.type": "#microsoft.graph.deviceManagementConfigurationPolicy",
        technologies: "enrollment",
        name: profileName,
        description: "Imported by Intune Hydration Kit",
      },
    ]);

    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue({ id: "new-profile-id" }),
      delete: vi.fn(),
      getCollection: vi.fn().mockResolvedValue([
        {
          id: "existing-profile-id",
          name: profileName,
          description: "Imported by Intune Hydration Kit",
        },
      ]),
    } as unknown as ExecutionContext["client"];

    const task: HydrationTask = {
      id: "enrollment-rerun-fetch",
      category: "enrollment",
      operation: "create",
      itemName: profileName,
      status: "pending",
    };

    const context: ExecutionContext = {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
    };

    const result = await executeEnrollmentTask(task, context);

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      error: "Already exists",
    });
    expect(client.getCollection).toHaveBeenCalledWith(
      "/deviceManagement/configurationPolicies?$select=id,name,description"
    );
    expect(client.post).not.toHaveBeenCalled();
  });

  describe("device preparation group", () => {
    const POLICY = "[IHD] Windows Autopilot device preparation - User Driven";
    const GROUP = "[IHD] Windows Autopilot device preparation";
    const RETRIEVE = "/deviceManagement/configurationPolicies('policy-1')/retrieveEnrollmentTimeDeviceMembershipTarget";
    const SET = "/deviceManagement/configurationPolicies('policy-1')/setEnrollmentTimeDeviceMembershipTarget";
    const MARKED = "Imported by Intune Hydration Kit";
    const task = (itemName = POLICY): HydrationTask => ({ id: "t", category: "enrollment", operation: "create", itemName, status: "pending" });
    const cachedGroup = { id: "group-1", displayName: GROUP } as DeviceGroup;

    function setup(overrides: Partial<ExecutionContext> = {}, name = POLICY) {
      mockGetCachedTemplates.mockReturnValue([{ technologies: "enrollment", name, description: "", settings: [] }]);
      const client = {
        get: vi.fn().mockResolvedValue({ enrollmentTimeDeviceMembershipTargetValidationStatuses: [] }),
        getCollection: vi.fn().mockResolvedValue([]),
        post: vi.fn().mockResolvedValue({ id: "policy-1" }),
        postAction: vi.fn().mockResolvedValue({ validationSucceeded: true }),
        wait: vi.fn().mockResolvedValue("completed"),
      };
      const context = {
        client: client as unknown as ExecutionContext["client"],
        operationMode: "create",
        isPreview: false,
        stopOnFirstError: false,
        ...overrides,
      } as ExecutionContext;
      return { client, context };
    }

    it("links the group of the run to a new policy without a group search", async () => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });

      const result = await executeEnrollmentTask(task(), context);

      expect(result).toMatchObject({ success: true, skipped: false, createdId: "policy-1" });
      expect(client.postAction).toHaveBeenCalledExactlyOnceWith(
        SET,
        { enrollmentTimeDeviceMembershipTargets: [{ targetType: "staticSecurityGroup", targetId: "group-1" }] },
        "beta",
        expect.any(Function)
      );
      expect(client.getCollection.mock.calls.some(([path]) => path.startsWith("/groups"))).toBe(false);
      const isRetryable = client.postAction.mock.calls[0][3] as (error: unknown) => boolean;
      expect(isRetryable(Object.assign(new Error("not found"), { status: 404 }))).toBe(true);
      expect(isRetryable(Object.assign(new Error("bad request"), { status: 400 }))).toBe(false);
    });

    it("finds a group in the tenant that the run does not know", async () => {
      const { client, context } = setup();
      client.getCollection.mockImplementation(async (path: string) => (path.startsWith("/groups") ? [cachedGroup] : []));

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({ success: true });
      expect(client.getCollection).toHaveBeenCalledWith(
        `/groups?$filter=${encodeURIComponent(`displayName eq '${GROUP}'`)}&$select=id,displayName`,
        "v1.0"
      );
      expect(client.postAction).toHaveBeenCalledOnce();
    });

    it("fails and keeps the policy ID when the group does not exist", async () => {
      const { client, context } = setup();

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({
        success: false,
        skipped: false,
        createdId: "policy-1",
        error: `Policy created, but device preparation group "${GROUP}" was not found for assignment`,
      });
      expect(client.postAction).not.toHaveBeenCalled();
    });

    it("fails with the Graph error when the assignment is refused", async () => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });
      client.postAction.mockRejectedValue(Object.assign(new Error("No permission"), { status: 403, code: "Forbidden" }));

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({
        success: false,
        createdId: "policy-1",
        error: `Policy created, but failed to assign group "${GROUP}": No permission`,
        errorStatus: 403,
        errorCode: "Forbidden",
      });
    });

    it.each([
      [{ validationSucceeded: false }, "target validation failed"],
      [
        {
          value: {
            validationSucceeded: false,
            enrollmentTimeDeviceMembershipTargetValidationStatuses: [
              { targetId: "group-1", targetValidationErrorCode: "notStaticSecurityGroup", validationSucceeded: false },
            ],
          },
        },
        "notStaticSecurityGroup",
      ],
    ])("fails when Intune does not accept the group (%#)", async (response, reason) => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });
      client.postAction.mockResolvedValue(response);

      const result = await executeEnrollmentTask(task(), context);

      expect(result.success).toBe(false);
      expect(result.error).toContain(reason);
      expect(client.postAction).toHaveBeenCalledOnce();
      expect(client.wait).not.toHaveBeenCalled();
    });

    const rejected = (code: string) => ({
      validationSucceeded: false,
      enrollmentTimeDeviceMembershipTargetValidationStatuses: [{ targetId: "group-1", targetValidationErrorCode: code, validationSucceeded: false }],
    });

    it("sends the group again until Intune knows the new group and its owner", async () => {
      const onStatusUpdate = vi.fn();
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup], onStatusUpdate });
      client.postAction
        .mockResolvedValueOnce(rejected("securityGroupNotFound"))
        .mockResolvedValueOnce(rejected("firstPartyAppNotAnOwner"));

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({ success: true, createdId: "policy-1" });
      expect(client.postAction).toHaveBeenCalledTimes(3);
      expect(client.wait.mock.calls).toEqual([[5_000], [10_000]]);
      expect(onStatusUpdate).toHaveBeenCalledTimes(2);
      expect(client.post).toHaveBeenCalledOnce();
    });

    it("stops after two minutes when Intune never finds the group", async () => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });
      client.postAction.mockResolvedValue(rejected("securityGroupNotFound"));

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({
        success: false,
        createdId: "policy-1",
        error: `Policy created, but failed to assign group "${GROUP}": Intune did not accept the group: securityGroupNotFound`,
      });
      expect(client.wait.mock.calls.reduce((total, [delay]) => total + (delay as number), 0)).toBe(120_000);
    });

    it("stops the wait when the run is cancelled, and still says that the policy exists", async () => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });
      client.postAction.mockResolvedValue(rejected("securityGroupNotFound"));
      client.wait.mockResolvedValue("cancelled");

      const result = await executeEnrollmentTask(task(), context);

      expect(result).toMatchObject({ success: false, skipped: false });
      expect(result.error).toMatch(/^Policy created, but failed to assign group/);
      expect(client.postAction).toHaveBeenCalledOnce();
    });

    it("fails when Graph returns no policy ID", async () => {
      const { client, context } = setup({ cachedIntuneGroups: [cachedGroup] });
      client.post.mockResolvedValue({});

      expect((await executeEnrollmentTask(task(), context)).error).toContain("Graph returned no ID");
      expect(client.postAction).not.toHaveBeenCalled();
    });

    it("does not link another device preparation policy", async () => {
      const { client, context } = setup({}, "[IHD] Other policy");

      expect(await executeEnrollmentTask(task("[IHD] Other policy"), context)).toMatchObject({ success: true, createdId: "policy-1" });
      expect(client.postAction).not.toHaveBeenCalled();
    });

    it("sends no write in a preview", async () => {
      const { client, context } = setup({ isPreview: true });

      expect(await executeEnrollmentTask(task(), context)).toMatchObject({ success: true, skipped: false });
      expect(client.post).not.toHaveBeenCalled();
      expect(client.postAction).not.toHaveBeenCalled();
    });

    const existing = (description = MARKED) => ({ cachedSettingsCatalogPolicies: [{ id: "policy-1", name: POLICY, description }] });

    it.each([
      ["a valid status", { validationSucceeded: true, enrollmentTimeDeviceMembershipTargetValidationStatuses: [{ targetId: "admin-group", validationSucceeded: true }] }],
      ["a target without a status", { value: [{ enrollmentTimeDeviceMembershipTargets: [{ targetId: "admin-group" }] }] }],
    ])("skips an existing policy with %s and no warning", async (_name, response) => {
      const { client, context } = setup(existing());
      client.get.mockResolvedValue(response);

      const result = await executeEnrollmentTask(task(), context);

      expect(result).toMatchObject({ skipped: true, skipKind: "noOp" });
      expect(result.warning).toBeUndefined();
      expect(client.get).toHaveBeenCalledWith(RETRIEVE);
    });

    it.each([
      ["no target", { enrollmentTimeDeviceMembershipTargetValidationStatuses: [] }],
      ["an empty response", undefined],
      [
        "a deleted group",
        {
          validationSucceeded: false,
          enrollmentTimeDeviceMembershipTargetValidationStatuses: [
            { targetValidationErrorCode: "securityGroupNotFound", targetId: "gone", validationSucceeded: false },
          ],
        },
      ],
    ])("warns about an existing kit policy with %s, and does not change it", async (_name, response) => {
      const { client, context } = setup({ ...existing(), cachedIntuneGroups: [cachedGroup] });
      client.get.mockResolvedValue(response);

      const result = await executeEnrollmentTask(task(), context);

      expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
      expect(result.warning).toContain(GROUP);
      expect(client.post).not.toHaveBeenCalled();
      expect(client.postAction).not.toHaveBeenCalled();
    });

    it("warns when the group of an existing kit policy cannot be read", async () => {
      const { client, context } = setup(existing());
      client.get.mockRejectedValue(new Error("Graph is down"));

      const result = await executeEnrollmentTask(task(), context);

      expect(result).toMatchObject({ success: true, skipped: true });
      expect(result.warning).toContain("could not be checked: Graph is down");
    });

    it("does not inspect an existing policy without the kit marker", async () => {
      const { client, context } = setup(existing("Made by hand"));

      expect((await executeEnrollmentTask(task(), context)).warning).toBeUndefined();
      expect(client.get).not.toHaveBeenCalled();
    });
  });
});
