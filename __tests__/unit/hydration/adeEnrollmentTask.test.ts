import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";
import { DEP_IOS_ODATA_TYPE, DEP_MACOS_ODATA_TYPE, NO_DEP_TOKEN_SKIP_REASON } from "@/lib/graph/enrollment";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";

const { mockGetCachedTemplates } = vi.hoisted(() => ({
  mockGetCachedTemplates: vi.fn(),
}));

vi.mock("@/lib/templates/loader", () => ({
  getCachedTemplates: mockGetCachedTemplates,
}));

import { executeEnrollmentTask } from "@/lib/hydration/taskExecutors/enrollmentTask";
import { resolveDeleteTarget } from "@/lib/hydration/deleteResolver";

const IOS_NAME = "[IHD] iOS and iPadOS ADE Enrollment Profile";
const MACOS_NAME = "[IHD] macOS ADE Enrollment Profile";

const iosTemplate = {
  "@odata.type": DEP_IOS_ODATA_TYPE,
  displayName: IOS_NAME,
  description: `Corporate-owned iOS ADE profile ${HYDRATION_MARKER}`,
};

const macosTemplate = {
  "@odata.type": DEP_MACOS_ODATA_TYPE,
  displayName: MACOS_NAME,
  description: `Corporate-owned macOS ADE profile ${HYDRATION_MARKER}`,
};

function task(itemName: string, operation: HydrationTask["operation"] = "create"): HydrationTask {
  return { id: itemName, category: "enrollment", operation, itemName, status: "pending" };
}

function setup(overrides: Partial<ExecutionContext> = {}) {
  mockGetCachedTemplates.mockReturnValue([iosTemplate, macosTemplate]);
  const client = {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn().mockResolvedValue({ id: "ade-1" }),
    delete: vi.fn(),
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

describe("Apple ADE enrollment tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves the ABM token once and skips every ADE profile when none exists", async () => {
    const onStatusUpdate = vi.fn();
    const { client, context } = setup({ onStatusUpdate });

    const ios = await executeEnrollmentTask(task(IOS_NAME), context);
    const macos = await executeEnrollmentTask(task(MACOS_NAME), context);

    expect(ios).toMatchObject({ skipped: true, skipKind: "blocked", error: NO_DEP_TOKEN_SKIP_REASON });
    expect(macos).toMatchObject({ skipped: true, skipKind: "blocked", error: NO_DEP_TOKEN_SKIP_REASON });
    expect(client.getCollection).toHaveBeenCalledTimes(1);
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/depOnboardingSettings");
    expect(client.post).not.toHaveBeenCalled();
    expect(onStatusUpdate).toHaveBeenCalledTimes(1);
    expect(onStatusUpdate.mock.calls[0]?.[0].message).toContain("No Apple Business Manager (DEP) token configured");
    expect(JSON.stringify(context.depOnboardingSettings)).not.toMatch(/secret|tokenValue/i);
  });

  it("creates an ADE profile under the first token after the existence check", async () => {
    const { client, context } = setup();
    client.getCollection.mockImplementation(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1", token: "secret-token" }];
      return [];
    });

    const result = await executeEnrollmentTask(task(IOS_NAME), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "ade-1" });
    expect(client.post).toHaveBeenCalledWith(
      "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles",
      expect.objectContaining({ displayName: IOS_NAME, "@odata.type": DEP_IOS_ODATA_TYPE })
    );
    expect(context.depOnboardingSettings).toEqual({ tokens: [{ id: "token-1" }] });
  });

  it("writes nothing in preview mode", async () => {
    const { client, context } = setup({ isPreview: true });
    client.getCollection.mockImplementation(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1" }];
      return [];
    });

    await expect(executeEnrollmentTask(task(IOS_NAME), context)).resolves.toMatchObject({ success: true, skipped: false });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips preview and create when the ADE profile already exists", async () => {
    const { client, context } = setup({ isPreview: true });
    client.getCollection.mockImplementation(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1" }];
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [{ id: "existing", displayName: IOS_NAME, "@odata.type": DEP_IOS_ODATA_TYPE }];
      }
      return [];
    });

    await expect(executeEnrollmentTask(task(IOS_NAME), context)).resolves.toMatchObject({
      skipped: true,
      skipKind: "noOp",
      error: "Already exists",
    });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("deletes a marked ADE profile without reading Graph assignments", async () => {
    const { client, context } = setup({ operationMode: "delete" });
    client.getCollection.mockImplementation(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1" }];
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [
          {
            id: "ios-1",
            displayName: IOS_NAME,
            description: HYDRATION_MARKER,
            "@odata.type": DEP_IOS_ODATA_TYPE,
          },
        ];
      }
      return [];
    });
    client.get.mockResolvedValue({
      id: "ios-1",
      displayName: IOS_NAME,
      description: HYDRATION_MARKER,
      "@odata.type": DEP_IOS_ODATA_TYPE,
    });

    await expect(resolveDeleteTarget(task(IOS_NAME, "delete"), context)).resolves.toMatchObject({
      action: "delete",
      target: {
        id: "ios-1",
        url: "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles/ios-1",
        assignmentsUrl: null,
      },
    });
  });

  it("does not delete an ADE profile without the hydration marker", async () => {
    const { client, context } = setup({ operationMode: "delete" });
    client.getCollection.mockImplementation(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1" }];
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [{ id: "ios-1", displayName: IOS_NAME, description: "Made by hand", "@odata.type": DEP_IOS_ODATA_TYPE }];
      }
      return [];
    });
    client.get.mockResolvedValue({
      id: "ios-1",
      displayName: IOS_NAME,
      description: "Made by hand",
    });

    await expect(resolveDeleteTarget(task(IOS_NAME, "delete"), context)).resolves.toMatchObject({
      action: "skip",
      skipKind: "blocked",
    });
  });
});
