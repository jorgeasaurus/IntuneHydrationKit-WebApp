import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionContext, ExecutionResult } from "@/lib/hydration/types";
import type { ActivityMessage } from "@/types/hydration";
import type { HydrationTask } from "@/types/hydration";

const {
  mockGetIntuneGroups,
  mockGetAllFilters,
  mockGetAllAppProtectionPolicies,
  mockGetCachedTemplates,
  mockGetBatchConfig,
  mockExecuteTasksInBatches,
  mockExecuteDeletesInParallel,
  mockSupportsBatchCreate,
  mockSupportsParallelDelete,
  mockSleep,
  mockSleepWithExecutionControl,
  mockWaitWhilePaused,
  mockExecuteGroupTask,
  mockExecuteFilterTask,
  mockExecuteComplianceTask,
  mockExecuteConditionalAccessTask,
  mockExecuteAppProtectionTask,
  mockExecuteEnrollmentTask,
  mockExecuteBaselineTask,
  mockExecuteCISBaselineTask,
} = vi.hoisted(() => ({
  mockGetIntuneGroups: vi.fn(),
  mockGetAllFilters: vi.fn(),
  mockGetAllAppProtectionPolicies: vi.fn(),
  mockGetCachedTemplates: vi.fn(),
  mockGetBatchConfig: vi.fn(),
  mockExecuteTasksInBatches: vi.fn(),
  mockExecuteDeletesInParallel: vi.fn(),
  mockSupportsBatchCreate: vi.fn(),
  mockSupportsParallelDelete: vi.fn(),
  mockSleep: vi.fn(),
  mockSleepWithExecutionControl: vi.fn(),
  mockWaitWhilePaused: vi.fn(),
  mockExecuteGroupTask: vi.fn(),
  mockExecuteFilterTask: vi.fn(),
  mockExecuteComplianceTask: vi.fn(),
  mockExecuteConditionalAccessTask: vi.fn(),
  mockExecuteAppProtectionTask: vi.fn(),
  mockExecuteEnrollmentTask: vi.fn(),
  mockExecuteBaselineTask: vi.fn(),
  mockExecuteCISBaselineTask: vi.fn(),
}));

vi.mock("@/lib/graph/groups", () => ({
  getIntuneGroups: mockGetIntuneGroups,
}));

vi.mock("@/lib/graph/filters", () => ({
  getAllFilters: mockGetAllFilters,
}));

vi.mock("@/lib/graph/appProtection", () => ({
  getAllAppProtectionPolicies: mockGetAllAppProtectionPolicies,
}));

vi.mock("@/lib/templates/loader", () => ({
  getCachedTemplates: mockGetCachedTemplates,
}));

vi.mock("@/lib/config/batchConfig", () => ({
  getBatchConfig: mockGetBatchConfig,
}));

vi.mock("@/lib/hydration/batchExecutor", () => ({
  executeTasksInBatches: mockExecuteTasksInBatches,
  supportsBatchCreate: mockSupportsBatchCreate,
  supportsParallelDelete: mockSupportsParallelDelete,
}));

vi.mock("@/lib/hydration/parallelDelete", () => ({
  executeDeletesInParallel: mockExecuteDeletesInParallel,
}));

vi.mock("@/lib/hydration/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hydration/utils")>()),
  sleep: mockSleep,
  sleepWithExecutionControl: mockSleepWithExecutionControl,
  waitWhilePaused: mockWaitWhilePaused,
}));

vi.mock("@/lib/hydration/taskExecutors/groupTask", () => ({
  executeGroupTask: mockExecuteGroupTask,
}));
vi.mock("@/lib/hydration/taskExecutors/filterTask", () => ({
  executeFilterTask: mockExecuteFilterTask,
}));
vi.mock("@/lib/hydration/taskExecutors/complianceTask", () => ({
  executeComplianceTask: mockExecuteComplianceTask,
}));
vi.mock("@/lib/hydration/taskExecutors/conditionalAccessTask", () => ({
  executeConditionalAccessTask: mockExecuteConditionalAccessTask,
}));
vi.mock("@/lib/hydration/taskExecutors/appProtectionTask", () => ({
  executeAppProtectionTask: mockExecuteAppProtectionTask,
}));
vi.mock("@/lib/hydration/taskExecutors/enrollmentTask", () => ({
  executeEnrollmentTask: mockExecuteEnrollmentTask,
}));
vi.mock("@/lib/hydration/taskExecutors/baselineTask", () => ({
  executeBaselineTask: mockExecuteBaselineTask,
}));
vi.mock("@/lib/hydration/taskExecutors/cisBaselineTask", () => ({
  executeCISBaselineTask: mockExecuteCISBaselineTask,
}));

import { executeTasks } from "@/lib/hydration/engine";

describe("executeTasks", () => {
  const createTask = (
    id: string,
    category: HydrationTask["category"],
    itemName: string,
    operation: HydrationTask["operation"] = "create"
  ): HydrationTask => ({
    id,
    category,
    operation,
    itemName,
    status: "pending",
  });

  const createClient = () => ({
    delete: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    getCollection: vi.fn(),
    patch: vi.fn(),
    batch: vi.fn(),
  });

  const createContext = (
    overrides: Partial<ExecutionContext> = {}
  ): ExecutionContext => {
    const client = createClient();

    return {
      client: client as unknown as ExecutionContext["client"],
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      ...overrides,
    };
  };

  const expectSuccess = (task: HydrationTask): ExecutionResult => ({
    task,
    success: true,
    skipped: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockGetBatchConfig.mockReturnValue({
      enableBatching: false,
      defaultBatchSize: 20,
      delayBetweenBatches: 0,
    });
    mockSupportsBatchCreate.mockImplementation((category: string) =>
      ["groups", "filters", "conditionalAccess", "baseline", "cisBaseline"].includes(category)
    );
    mockSupportsParallelDelete.mockImplementation((category: string) =>
      ["groups", "filters", "compliance", "baseline", "cisBaseline"].includes(category)
    );

    mockSleep.mockResolvedValue(undefined);
    mockSleepWithExecutionControl.mockResolvedValue("completed");
    mockWaitWhilePaused.mockImplementation(
      async (controls: ExecutionContext) =>
        controls.shouldCancel?.() ? "cancelled" : "resumed",
    );

    mockGetIntuneGroups.mockResolvedValue([]);
    mockGetAllFilters.mockResolvedValue([]);
    mockGetAllAppProtectionPolicies.mockResolvedValue([]);
    mockGetCachedTemplates.mockReturnValue(undefined);

    mockExecuteTasksInBatches.mockResolvedValue([]);
    mockExecuteDeletesInParallel.mockResolvedValue([]);

    mockExecuteGroupTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteFilterTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteComplianceTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteConditionalAccessTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteAppProtectionTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteEnrollmentTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteBaselineTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
    mockExecuteCISBaselineTask.mockImplementation((task: HydrationTask) => Promise.resolve(expectSuccess(task)));
  });

  it("stops prefetching and cancels pending tasks after cancellation", async () => {
    const groupTask = createTask("group-1", "groups", "Group One");
    const filterTask = createTask("filter-1", "filters", "Filter One");
    let cancelled = false;
    mockGetIntuneGroups.mockImplementation(async () => {
      cancelled = true;
      return [];
    });

    const results = await executeTasks(
      [groupTask, filterTask],
      createContext({ shouldCancel: () => cancelled })
    );

    expect(mockGetIntuneGroups).toHaveBeenCalledTimes(1);
    expect(mockGetAllFilters).not.toHaveBeenCalled();
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.skipKind === "cancelled")).toBe(true);
  });

  it("prefetches relevant caches and routes sequential fallbacks after batch create setup", async () => {
    const baselineTemplates = [{ displayName: "[IHD] Baseline Template" }];
    const batchFallbackTask = createTask("group-fallback", "groups", "[IHD] Group Fallback");
    const filterTask = createTask("filter-batch", "filters", "[IHD] Filter");
    const complianceTask = createTask("compliance-batch", "compliance", "[IHD] Compliance");
    const conditionalAccessTask = createTask("ca-batch", "conditionalAccess", "[IHD] Conditional Access");
    const baselineTask = createTask("baseline-batch", "baseline", "[IHD] Baseline");
    const enrollmentTask = createTask("enrollment-sequential", "enrollment", "[IHD] Enrollment");
    const tasks = [
      batchFallbackTask,
      filterTask,
      complianceTask,
      conditionalAccessTask,
      baselineTask,
      enrollmentTask,
    ];

    mockGetBatchConfig.mockReturnValue({
      enableBatching: true,
      defaultBatchSize: 3,
      delayBetweenBatches: 0,
    });
    mockGetIntuneGroups.mockResolvedValue([{ id: "existing-group" }]);
    mockGetAllFilters.mockResolvedValue([{ id: "existing-filter" }]);
    mockGetAllAppProtectionPolicies.mockResolvedValue([{ id: "existing-app-protection" }]);
    mockGetCachedTemplates.mockImplementation((category?: string) =>
      category === "baseline" ? baselineTemplates : undefined
    );
    mockExecuteTasksInBatches.mockResolvedValue([
      { task: batchFallbackTask, success: false, skipped: false, error: "NEEDS_SEQUENTIAL_EXECUTION" },
      expectSuccess(filterTask),
      expectSuccess(conditionalAccessTask),
      expectSuccess(baselineTask),
    ]);

    const client = createClient();
    client.getCollection.mockImplementation((endpoint: string) => {
      if (endpoint === "/identity/conditionalAccess/policies?$select=id,displayName,state") {
        return Promise.resolve([{ id: "ca-1", displayName: "[IHD] Conditional Access", state: "disabled" }]);
      }
      if (endpoint === "/deviceManagement/deviceCompliancePolicies?$select=id,displayName,description") {
        return Promise.resolve([{ id: "compliance-1", displayName: "[IHD] Compliance" }]);
      }
      if (endpoint === "/deviceManagement/configurationPolicies?$select=id,name,description") {
        return Promise.resolve([{ id: "settings-1", name: "[IHD] Settings Catalog" }]);
      }
      if (endpoint === "/deviceManagement/compliancePolicies?$select=id,name,description") {
        return Promise.resolve([{ id: "v2-1", name: "[IHD] V2 Compliance" }]);
      }
      if (endpoint === "/deviceManagement/deviceConfigurations?$select=id,displayName,description") {
        return Promise.resolve([{ id: "device-config-1", displayName: "[IHD] Device Config" }]);
      }
      if (endpoint === "/deviceManagement/groupPolicyConfigurations?$select=id,displayName,description") {
        return Promise.resolve([{ id: "group-policy-1", displayName: "[IHD] Administrative Template" }]);
      }
      if (endpoint === "/deviceManagement/intents?$select=id,displayName,description") {
        return Promise.resolve([{ id: "intent-1", displayName: "[IHD] Endpoint Security" }]);
      }
      return Promise.resolve([]);
    });

    const statusUpdates: ActivityMessage[] = [];
    const context = createContext({
      client: client as unknown as ExecutionContext["client"],
      onStatusUpdate: (message) => statusUpdates.push(message),
    });

    const results = await executeTasks(tasks, context);

    expect(results).toHaveLength(6);
    expect(mockGetIntuneGroups).toHaveBeenCalledWith(context.client);
    expect(mockGetAllFilters).toHaveBeenCalledWith(context.client);
    expect(mockGetAllAppProtectionPolicies).toHaveBeenCalledWith(context.client);
    expect(client.getCollection).toHaveBeenCalledWith("/identity/conditionalAccess/policies?$select=id,displayName,state");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/deviceCompliancePolicies?$select=id,displayName,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/configurationPolicies?$select=id,name,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/compliancePolicies?$select=id,name,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/deviceConfigurations?$select=id,displayName,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/groupPolicyConfigurations?$select=id,displayName,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/intents?$select=id,displayName,description");
    expect(client.getCollection).toHaveBeenCalledWith("/deviceManagement/windowsDriverUpdateProfiles?$select=id,displayName,description");
    expect(context.cachedBaselineTemplates).toEqual(baselineTemplates);
    expect(mockExecuteTasksInBatches).toHaveBeenCalledWith(
      [batchFallbackTask, filterTask, conditionalAccessTask, baselineTask],
      context
    );
    expect(mockExecuteComplianceTask).toHaveBeenCalledWith(complianceTask, context);
    expect(mockExecuteEnrollmentTask).toHaveBeenCalledWith(enrollmentTask, context);
    expect(mockExecuteGroupTask).toHaveBeenCalledWith(batchFallbackTask, context);
    expect(mockSleepWithExecutionControl).toHaveBeenCalledTimes(2);
    // The queue order: the group exists before the enrollment policy that needs it.
    expect(mockExecuteGroupTask.mock.invocationCallOrder[0]).toBeLessThan(mockExecuteEnrollmentTask.mock.invocationCallOrder[0]);
    expect(statusUpdates.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        "Checking tenant for existing resources (6 items selected)...",
        "Tenant check complete - starting execution...",
        "Starting batch creation (3 items per batch)...",
      ])
    );
  });

  it.each([
    ["sequential", { enableBatching: false }, { stopOnFirstError: true }],
    ["batch", { enableBatching: true }, { stopOnFirstError: false }],
  ])("prefetches every tenant cache that compliance and CIS creates need in %s mode", async (_label, batchConfig, contextOverrides) => {
    mockGetBatchConfig.mockReturnValue({ defaultBatchSize: 20, delayBetweenBatches: 0, ...batchConfig });
    const client = createClient();
    client.getCollection.mockResolvedValue([]);
    const context = createContext({
      client: client as unknown as ExecutionContext["client"],
      ...contextOverrides,
    });

    await executeTasks(
      [createTask("compliance-1", "compliance", "[IHD] Linux"), createTask("cis-1", "cisBaseline", "[IHD] CIS")],
      context,
    );

    const endpoints = client.getCollection.mock.calls.map(([endpoint]) => endpoint);
    expect(endpoints).toEqual(expect.arrayContaining([
      "/deviceManagement/deviceCompliancePolicies?$select=id,displayName,description",
      "/deviceManagement/compliancePolicies?$select=id,name,description",
      "/deviceManagement/configurationPolicies?$select=id,name,description",
      "/deviceManagement/deviceConfigurations?$select=id,displayName,description",
      "/deviceManagement/groupPolicyConfigurations?$select=id,displayName,description",
      "/deviceManagement/intents?$select=id,displayName,description",
      "/deviceManagement/windowsDriverUpdateProfiles?$select=id,displayName,description",
    ]));
    expect(client.get).not.toHaveBeenCalled();
    expect(context.cachedV2CompliancePolicies).toEqual([]);
  });

  it("leaves a cache unset and records the reason when its prefetch fails", async () => {
    const client = createClient();
    client.getCollection.mockImplementation((endpoint: string) =>
      endpoint.startsWith("/deviceManagement/compliancePolicies")
        ? Promise.reject(new Error("Graph API error 403 - Forbidden"))
        : Promise.resolve([]),
    );
    const statusUpdates: ActivityMessage[] = [];
    const context = createContext({
      client: client as unknown as ExecutionContext["client"],
      onStatusUpdate: (message) => statusUpdates.push(message),
    });

    await executeTasks([createTask("compliance-1", "compliance", "[IHD] Linux")], context);

    expect(context.cachedV2CompliancePolicies).toBeUndefined();
    expect(context.cachedCompliancePolicies).toEqual([]);
    expect(context.prefetchErrors?.cachedV2CompliancePolicies).toContain("403");
    expect(statusUpdates).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "error", message: expect.stringContaining("V2 Compliance policies") }),
    ]));
  });

  it("marks remaining non-batchable delete tasks as cancelled after parallel deletes pause-cancel", async () => {
    const batchTask = createTask("group-delete", "groups", "[IHD] Batch Group", "delete");
    const sequentialTask = createTask("enrollment-delete", "enrollment", "[IHD] Enrollment", "delete");

    mockGetBatchConfig.mockReturnValue({
      enableBatching: true,
      defaultBatchSize: 2,
      delayBetweenBatches: 0,
    });
    let cancelled = false;
    mockExecuteDeletesInParallel.mockImplementation(async () => {
      cancelled = true;
      return [expectSuccess(batchTask)];
    });

    const results = await executeTasks(
      [batchTask, sequentialTask],
      createContext({
        operationMode: "delete",
        shouldCancel: () => cancelled,
      })
    );

    expect(mockExecuteDeletesInParallel).toHaveBeenCalledWith([batchTask], expect.objectContaining({ operationMode: "delete" }));
    expect(results).toEqual([
      expect.objectContaining({ task: batchTask, success: true, skipped: false }),
      expect.objectContaining({
        task: sequentialTask,
        success: false,
        skipped: true,
        error: "Cancelled by user",
      }),
    ]);
    expect(sequentialTask.status).toBe("skipped");
    expect(mockExecuteEnrollmentTask).not.toHaveBeenCalled();
  });

  it("keeps Conditional Access deletion sequential while batching other deletes", async () => {
    const batchTask = createTask("group-delete", "groups", "[IHD] Batch Group", "delete");
    const conditionalAccessTask = createTask("ca-delete", "conditionalAccess", "[IHD] Conditional Access", "delete");

    mockGetBatchConfig.mockReturnValue({ enableBatching: true, defaultBatchSize: 2, delayBetweenBatches: 0 });
    mockExecuteDeletesInParallel.mockResolvedValue([expectSuccess(batchTask)]);
    mockExecuteConditionalAccessTask.mockResolvedValue(expectSuccess(conditionalAccessTask));

    const results = await executeTasks(
      [batchTask, conditionalAccessTask],
      createContext({ operationMode: "delete" })
    );

    expect(mockExecuteDeletesInParallel).toHaveBeenCalledWith([batchTask], expect.objectContaining({ operationMode: "delete" }));
    expect(mockExecuteConditionalAccessTask).toHaveBeenCalledWith(conditionalAccessTask, expect.objectContaining({ operationMode: "delete" }));
    expect(results).toEqual([
      expect.objectContaining({ task: batchTask, success: true }),
      expect.objectContaining({ task: conditionalAccessTask, success: true }),
    ]);
  });

  it("emits preview status and marks all remaining tasks cancelled when pause-cancelled in sequential mode", async () => {
    const firstTask = createTask("group-preview-1", "groups", "[IHD] Preview Group 1");
    const secondTask = createTask("group-preview-2", "groups", "[IHD] Preview Group 2");
    const statusUpdates: ActivityMessage[] = [];

    let cancelled = false;

    const results = await executeTasks(
      [firstTask, secondTask],
      createContext({
        isPreview: true,
        shouldCancel: () => cancelled,
        onStatusUpdate: (message) => {
          statusUpdates.push(message);
          if (message.message.startsWith("Running preview")) cancelled = true;
        },
      })
    );

    expect(results).toEqual([
      expect.objectContaining({ task: firstTask, success: false, skipped: true, error: "Cancelled by user" }),
      expect.objectContaining({ task: secondTask, success: false, skipped: true, error: "Cancelled by user" }),
    ]);
    expect(mockExecuteGroupTask).not.toHaveBeenCalled();
    for (const task of [firstTask, secondTask]) {
      expect(task.startTime).toBeInstanceOf(Date);
      expect(task.endTime).toBeInstanceOf(Date);
      expect(task.endTime?.getTime()).toBeGreaterThanOrEqual(task.startTime?.getTime() ?? 0);
    }
    expect(statusUpdates.map(({ message }) => message)).toContain(
      "Running preview (create mode) - no changes will be made..."
    );
  });

  it("skips driver update tasks without a license and then stops on the next failure", async () => {
    mockGetBatchConfig.mockReturnValue({
      enableBatching: true,
      defaultBatchSize: 20,
      delayBetweenBatches: 0,
    });
    const driverUpdateTask = createTask(
      "driver-update",
      "baseline",
      "[IHD] WUfB Drivers - Windows 11"
    );
    const failingGroupTask = createTask("group-failure", "groups", "[IHD] Group Failure");
    const untouchedTask = createTask("group-untouched", "groups", "[IHD] Group Untouched");

    mockExecuteGroupTask.mockResolvedValueOnce({
      task: failingGroupTask,
      success: false,
      skipped: false,
      error: "Group creation failed",
    });

    const results = await executeTasks(
      [driverUpdateTask, failingGroupTask, untouchedTask],
      createContext({
        stopOnFirstError: true,
        hasWindowsDriverUpdateLicense: false,
      })
    );

    expect(results).toEqual([
      expect.objectContaining({
        task: driverUpdateTask,
        success: true,
        skipped: true,
        error: "No Windows Driver Update license (Windows E3/E5, Microsoft 365 E3/E5, etc.)",
      }),
      expect.objectContaining({
        task: failingGroupTask,
        success: false,
        skipped: false,
        error: "Group creation failed",
      }),
      expect.objectContaining({
        task: untouchedTask,
        success: false,
        skipped: true,
        skipKind: "blocked",
        error: "Not run because execution stopped after an earlier failure.",
      }),
    ]);
    expect(mockExecuteBaselineTask).not.toHaveBeenCalled();
    expect(mockExecuteTasksInBatches).not.toHaveBeenCalled();
    expect(mockExecuteGroupTask).toHaveBeenCalledTimes(1);
    expect(untouchedTask).toMatchObject({
      status: "skipped",
      skipKind: "blocked",
      error: "Not run because execution stopped after an earlier failure.",
    });
  });

  it("sends driver update delete tasks to the delete path when the license is missing", async () => {
    mockGetBatchConfig.mockReturnValue({
      enableBatching: false,
      defaultBatchSize: 20,
      delayBetweenBatches: 0,
    });
    const driverDeleteTask = createTask("driver-delete", "baseline", "[IHD] WUfB Drivers - Windows 11", "delete");
    mockExecuteBaselineTask.mockResolvedValueOnce({ task: driverDeleteTask, success: true, skipped: false });

    const results = await executeTasks(
      [driverDeleteTask],
      createContext({ operationMode: "delete", hasWindowsDriverUpdateLicense: false })
    );

    expect(mockExecuteBaselineTask).toHaveBeenCalledTimes(1);
    expect(results).toEqual([expect.objectContaining({ task: driverDeleteTask, success: true, skipped: false })]);
  });

  it("uses sequential delete execution when stop on first error is enabled", async () => {
    const failingTask = createTask("delete-failure", "groups", "[IHD] Delete Failure", "delete");
    const untouchedTask = createTask("delete-untouched", "groups", "[IHD] Delete Untouched", "delete");
    mockGetBatchConfig.mockReturnValue({
      enableBatching: true,
      defaultBatchSize: 20,
      delayBetweenBatches: 0,
    });
    mockExecuteGroupTask.mockResolvedValueOnce({
      task: failingTask,
      success: false,
      skipped: false,
      error: "Delete failed",
    });

    const results = await executeTasks(
      [failingTask, untouchedTask],
      createContext({ operationMode: "delete", stopOnFirstError: true }),
    );

    expect(mockExecuteDeletesInParallel).not.toHaveBeenCalled();
    expect(mockExecuteGroupTask).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      expect.objectContaining({ task: failingTask, success: false, skipped: false }),
      expect.objectContaining({ task: untouchedTask, skipped: true, skipKind: "blocked" }),
    ]);
  });
});
