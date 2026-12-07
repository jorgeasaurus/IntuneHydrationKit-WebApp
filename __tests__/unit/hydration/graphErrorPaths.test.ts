import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSleepWithExecutionControl } = vi.hoisted(() => ({
  mockSleepWithExecutionControl: vi.fn(),
}));

// The retry and batch waits end at once. Everything else runs for real.
vi.mock("@/lib/hydration/utils", async () => {
  const actual = await vi.importActual("@/lib/hydration/utils");
  return { ...actual, sleepWithExecutionControl: mockSleepWithExecutionControl };
});

import { createWin32AppFromPackage } from "@/lib/graph/win32Apps";
import { executeTasksInBatches } from "@/lib/hydration/batchExecutor";
import {
  RETIRED_AGENT_CONDITION_SKIP_REASON,
  getPrivatePreviewSkipReason,
} from "@/lib/hydration/conditionalAccessBatch";
import { DELETE_REASONS } from "@/lib/hydration/deleteResolver";
import { executeTasks } from "@/lib/hydration/engine";
import { executeBaselineTask } from "@/lib/hydration/taskExecutors/baselineTask";
import { executeCISBaselineTask } from "@/lib/hydration/taskExecutors/cisBaselineTask";
import { executeComplianceTask } from "@/lib/hydration/taskExecutors/complianceTask";
import { executeNotificationTask } from "@/lib/hydration/taskExecutors/notificationTask";
import { executeWin32AppTask } from "@/lib/hydration/taskExecutors/win32AppTask";
import type { ExecutionContext } from "@/lib/hydration/types";
import { updateExistingObject } from "@/lib/hydration/updateResolver";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import { SEVEN_ZIP_WIN32_APP } from "@/templates/win32Apps";
import type { HydrationTask, TaskCategory } from "@/types/hydration";
import { serveCachedObjects } from "../../helpers/tenantObjectReads";

const MARKER = "Imported by Intune Hydration Kit";
const GROUP = "[IHD] Intune - Windows Devices";
const FILTER = "[IHD] Windows - Corporate";
const AGENT_POLICY = "[IHD] Block all agent identities from accessing resources";

/** An error in the shape that GraphClient throws for a Graph error response. */
function graphError(status: number, code?: string, message = `[${status}] Graph error`): Error {
  return Object.assign(new Error(message), { status }, code ? { code } : {});
}

function task(category: TaskCategory, itemName: string, operation: HydrationTask["operation"] = "create"): HydrationTask {
  return { id: `${category}-${operation}`, category, operation, itemName, status: "pending" };
}

function createClient(overrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn().mockResolvedValue({ value: [] }),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn(),
    postNoRetry: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn().mockResolvedValue(undefined),
    batch: vi.fn(),
    findCreatedObjects: vi.fn().mockResolvedValue([undefined]),
    ...overrides,
  };
}

function context(client: ReturnType<typeof createClient>, overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: client as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedIntuneGroups: [],
    cachedConditionalAccessPolicies: [],
    ...overrides,
  };
}

/** A $batch result that answers each request with the given status and Graph error body. */
function batchFailure(status: number, error: Record<string, unknown>) {
  return vi.fn(async (requests: Array<{ id: string }>) => ({
    responses: requests.map(({ id }) => ({ id, status, body: { error } })),
  }));
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockSleepWithExecutionControl.mockResolvedValue("completed");
  sessionStorage.clear();
  cacheTemplates("groups", [{ displayName: GROUP, description: `d ${MARKER}`, membershipRule: '(device.deviceOSType -eq "Windows")' }]);
  cacheTemplates("conditionalAccess", [
    {
      displayName: AGENT_POLICY,
      state: "disabled",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] } },
      grantControls: { operator: "OR", builtInControls: ["block"] },
    },
  ]);
});

afterEach(() => {
  for (const category of ["groups", "conditionalAccess", "compliance", "notification", "cisBaseline"]) {
    clearCategoryCache(category);
  }
  vi.restoreAllMocks();
});

describe("batch create", () => {
  it.each([
    [
      "1342: Targeting 'AllAgentIdUsers' in the users condition is no longer supported.",
      undefined,
      RETIRED_AGENT_CONDITION_SKIP_REASON,
    ],
    [
      "The server could not process the request because it is malformed or incorrect.",
      "1101: The tenant must be explicitly authorized to use the private preview feature: AccountRecovery.",
      getPrivatePreviewSkipReason("AccountRecovery"),
    ],
  ])("keeps the status and the code on a blocked Conditional Access policy: %s", async (message, innerMessage, reason) => {
    const client = createClient({
      batch: batchFailure(400, { code: "BadRequest", message, ...(innerMessage ? { innerError: { message: innerMessage } } : {}) }),
    });
    const policyTask = task("conditionalAccess", AGENT_POLICY);

    const [result] = await executeTasksInBatches([policyTask], context(client));

    expect(result).toMatchObject({ skipped: true, skipKind: "blocked", error: reason, errorStatus: 400, errorCode: "BadRequest" });
    expect(policyTask).toMatchObject({ status: "skipped", skipKind: "blocked", errorStatus: 400, errorCode: "BadRequest" });
  });

  it("keeps the status and the code when Graph rejects the whole batch request", async () => {
    const client = createClient({ batch: vi.fn().mockRejectedValue(graphError(400, "BadRequest")) });
    const groupTask = task("groups", GROUP);

    const [result] = await executeTasksInBatches([groupTask], context(client));

    expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 400, errorCode: "BadRequest" });
    expect(groupTask).toMatchObject({ status: "failed", errorStatus: 400, errorCode: "BadRequest" });
  });

  it("keeps the status and the code when the batch request stays throttled after the retries", async () => {
    const client = createClient({ batch: vi.fn().mockRejectedValue(graphError(429, "TooManyRequests")) });
    const groupTask = task("groups", GROUP);

    await executeTasksInBatches([groupTask], context(client));

    expect(groupTask).toMatchObject({ status: "failed", errorStatus: 429, errorCode: "TooManyRequests" });
    expect(groupTask.error).toContain("after");
  });

  it("keeps the status and the code of a batch request with an unknown outcome when the object is not found", async () => {
    const client = createClient({ batch: vi.fn().mockRejectedValue(graphError(502, "BadGateway")) });
    const groupTask = task("groups", GROUP);

    await executeTasksInBatches([groupTask], context(client));

    expect(client.findCreatedObjects).toHaveBeenCalledTimes(1);
    expect(groupTask).toMatchObject({ status: "failed", errorStatus: 502, errorCode: "BadGateway" });
  });

  it("keeps the status and the code of a 5xx response in a batch when the object is not found", async () => {
    const client = createClient({ batch: batchFailure(500, { code: "InternalServerError", message: "Internal error" }) });
    const groupTask = task("groups", GROUP);

    const [result] = await executeTasksInBatches([groupTask], context(client));

    expect(client.findCreatedObjects).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: false, errorStatus: 500, errorCode: "InternalServerError" });
    expect(groupTask).toMatchObject({ status: "failed", errorStatus: 500, errorCode: "InternalServerError" });
  });
});

describe("delete", () => {
  const FILTER_IN_USE = graphError(
    400,
    undefined,
    '[400] { "_version": 3, "Message": "5001:An assignment filter is associated with existing assignments. Delete all the assignments for the filter and try again." }',
  );

  function deleteContext(client: ReturnType<typeof createClient>, stopOnFirstError: boolean): ExecutionContext {
    return serveCachedObjects(
      context(client, {
        operationMode: "delete",
        stopOnFirstError,
        cachedFilters: [{ id: "filter-id", displayName: FILTER, description: MARKER }] as never,
      }),
    );
  }

  // stopOnFirstError turns batching off: the sequential path instead of the parallel delete path.
  describe.each([
    ["parallel", false],
    ["sequential", true],
  ])("%s path", (_path, stopOnFirstError) => {
    it("keeps the status of a device filter that assignments use (Intune gives no error code)", async () => {
      const client = createClient({ delete: vi.fn().mockRejectedValue(FILTER_IN_USE) });
      const filterTask = task("filters", FILTER, "delete");

      const [result] = await executeTasks([filterTask], deleteContext(client, stopOnFirstError));

      expect(filterTask).toMatchObject({ status: "skipped", skipKind: "blocked", error: DELETE_REASONS.filterInUse, errorStatus: 400 });
      expect(filterTask.errorCode).toBeUndefined();
      expect(result).toMatchObject({ skipped: true, skipKind: "blocked", errorStatus: 400 });
    });

    it("keeps the status and the code of a failed delete", async () => {
      const client = createClient({ delete: vi.fn().mockRejectedValue(graphError(403, "Forbidden")) });
      const filterTask = task("filters", FILTER, "delete");

      await executeTasks([filterTask], deleteContext(client, stopOnFirstError));

      expect(filterTask).toMatchObject({ status: "failed", errorStatus: 403, errorCode: "Forbidden" });
    });

    it("keeps the status and the code when the safety checks cannot read the object", async () => {
      const client = createClient({ get: vi.fn().mockRejectedValue(graphError(503, "ServiceUnavailable")) });
      const filterTask = task("filters", FILTER, "delete");
      const ctx = context(client, {
        operationMode: "delete",
        stopOnFirstError,
        cachedFilters: [{ id: "filter-id", displayName: FILTER, description: MARKER }] as never,
      });

      await executeTasks([filterTask], ctx);

      expect(client.delete).not.toHaveBeenCalled();
      expect(filterTask).toMatchObject({ status: "failed", errorStatus: 503, errorCode: "ServiceUnavailable" });
      expect(filterTask.error).toContain("Safety checks did not complete");
    });
  });

  describe("Win32 app safety checks", () => {
    function win32Context(client: ReturnType<typeof createClient>): ExecutionContext {
      return context(client, {
        operationMode: "delete",
        cachedWin32LobApps: [
          { id: "app-id", displayName: "7-Zip - [IHD]", description: MARKER, notes: "Imported from WinGet" },
        ] as never,
      });
    }

    it("keeps the status and the code when the assignments cannot be read", async () => {
      const client = createClient({ get: vi.fn().mockRejectedValue(graphError(403, "Forbidden")) });

      const result = await executeWin32AppTask(task("win32Apps", "7-Zip - [IHD]", "delete"), win32Context(client));

      expect(client.delete).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 403, errorCode: "Forbidden" });
      expect(result.error).toContain("Safety checks did not complete");
    });

    it("keeps the status and the code when the app cannot be read again before the delete", async () => {
      const client = createClient({
        get: vi.fn(async (url: string) => {
          if (url.endsWith("/assignments")) return { value: [] };
          throw graphError(503, "ServiceUnavailable");
        }),
      });

      const result = await executeWin32AppTask(task("win32Apps", "7-Zip - [IHD]", "delete"), win32Context(client));

      expect(client.get).toHaveBeenCalledWith("/deviceAppManagement/mobileApps/app-id", "beta");
      expect(client.delete).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 503, errorCode: "ServiceUnavailable" });
      expect(result.error).toContain("Safety checks did not complete");
    });
  });
});

describe("task executors", () => {
  it("keeps the status and the code of a failed OpenIntuneBaseline create", async () => {
    const name = "[IHD] Win - OIB - SC - Test";
    const client = createClient({ post: vi.fn().mockRejectedValue(graphError(400, "BadRequest")) });
    const ctx = context(client, {
      cachedSettingsCatalogPolicies: [],
      cachedBaselineTemplates: [
        { name, description: "d", platforms: "windows10", technologies: "mdm", settings: [], _oibPolicyType: "SettingsCatalog" },
      ] as never,
    });

    const result = await executeBaselineTask(task("baseline", name), ctx);

    expect(client.post).toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 400, errorCode: "BadRequest" });
  });

  it("keeps the status and the code of a failed CIS create", async () => {
    const name = "[IHD] CIS - Test";
    cacheTemplates("cisBaseline", [{ name, description: "d", platforms: "windows10", technologies: "mdm", settings: [] }]);
    const client = createClient({ post: vi.fn().mockRejectedValue(graphError(400, "BadRequest")) });

    const result = await executeCISBaselineTask(task("cisBaseline", name), context(client, { cachedSettingsCatalogPolicies: [] }));

    expect(client.post).toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 400, errorCode: "BadRequest" });
  });

  it("keeps the status and the code of a failed compliance create", async () => {
    const name = "[IHD] Windows - Compliance";
    cacheTemplates("compliance", [
      { "@odata.type": "#microsoft.graph.windows10CompliancePolicy", displayName: name, description: MARKER },
    ]);
    const client = createClient({ postNoRetry: vi.fn().mockRejectedValue(graphError(403, "Forbidden")) });

    const result = await executeComplianceTask(task("compliance", name), context(client, { cachedCompliancePolicies: [] }));

    expect(client.postNoRetry).toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 403, errorCode: "Forbidden" });
  });

  it("keeps the status and the code of the first localized notification message that failed", async () => {
    const name = "[IHD] First Alert";
    cacheTemplates("notification", [
      {
        displayName: name,
        brandingOptions: "includeCompanyLogo",
        roleScopeTagIds: ["0"],
        localizedMessages: [
          { isDefault: true, locale: "en-US", messageTemplate: "m", subject: "s" },
          { isDefault: false, locale: "de-DE", messageTemplate: "m", subject: "s" },
          { isDefault: false, locale: "fr-FR", messageTemplate: "m", subject: "s" },
        ],
      },
    ]);
    const post = vi
      .fn()
      .mockResolvedValueOnce({ id: "template-id", displayName: name })
      .mockResolvedValueOnce({ id: "message-1" })
      .mockRejectedValueOnce(graphError(400, "BadRequest"))
      .mockRejectedValueOnce(graphError(500, "InternalServerError"));
    const client = createClient({ post });

    const result = await executeNotificationTask(task("notification", name), context(client, { cachedNotificationTemplates: [] }));

    expect(result).toMatchObject({ success: false, createdId: "template-id", errorStatus: 400, errorCode: "BadRequest" });
  });

  describe("update of an existing object", () => {
    const freshGroup = {
      id: "g-1",
      displayName: GROUP,
      description: `d ${MARKER}`,
      groupTypes: ["DynamicMembership"],
      mailEnabled: false,
      securityEnabled: true,
      membershipRule: '(device.deviceOSType -eq "Linux")',
      membershipRuleProcessingState: "On",
    };

    function updateContext(client: ReturnType<typeof createClient>): ExecutionContext {
      return context(client, {
        updateExisting: true,
        cachedIntuneGroups: [{ id: "g-1", displayName: GROUP, description: `d ${MARKER}` }] as never,
      });
    }

    it("keeps the status and the code when the object cannot be read again", async () => {
      const client = createClient({ get: vi.fn().mockRejectedValue(graphError(404, "ResourceNotFound")) });

      const result = await updateExistingObject(task("groups", GROUP), updateContext(client));

      expect(client.patch).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 404, errorCode: "ResourceNotFound" });
    });

    it("keeps the status and the code of a failed update", async () => {
      const client = createClient({
        get: vi.fn().mockResolvedValue(freshGroup),
        patch: vi.fn().mockRejectedValue(graphError(400, "Request_BadRequest")),
      });

      const result = await updateExistingObject(task("groups", GROUP), updateContext(client));

      expect(client.patch).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ success: false, skipped: false, errorStatus: 400, errorCode: "Request_BadRequest" });
    });
  });

  it("keeps the status and the code of a Win32 create whose incomplete app could not be removed", async () => {
    const client = createClient({
      postNoRetry: vi.fn().mockResolvedValueOnce({ id: "app-id" }).mockRejectedValueOnce(graphError(503, "ServiceUnavailable")),
      delete: vi.fn().mockRejectedValue(new Error("delete failed")),
    });
    const packageFile = {
      encryptedContent: new Blob(["encrypted-content"]),
      encryptedContentName: "IntunePackage.intunewin",
      setupFile: "Install-WinGetPackage.ps1",
      unencryptedContentSize: 42,
      encryptionInfo: {
        encryptionKey: "key",
        macKey: "mac-key",
        initializationVector: "iv",
        mac: "mac",
        profileIdentifier: "ProfileVersion1",
        fileDigest: "digest",
        fileDigestAlgorithm: "SHA256",
      },
    };

    const error = await createWin32AppFromPackage(client as never, SEVEN_ZIP_WIN32_APP, packageFile, "detected").then(
      () => {
        throw new Error("The create did not fail.");
      },
      (caught: unknown) => caught as Error & { status?: number; code?: string },
    );

    expect(error.message).toContain("could not be removed");
    expect(error).toMatchObject({ status: 503, code: "ServiceUnavailable" });
  });
});
