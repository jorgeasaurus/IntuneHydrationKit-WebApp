import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAppProtectionPolicy } from "@/lib/graph/appProtection";
import { OUTCOME_UNKNOWN_NOT_FOUND, createGraphClient, type GraphClient } from "@/lib/graph/client";
import { compliancePolicyExists, findComplianceScriptForDelete } from "@/lib/graph/compliance";
import { enrollmentProfileExists, findEnrollmentProfileForDelete } from "@/lib/graph/enrollment";
import { resolveDeleteTarget } from "@/lib/hydration/deleteResolver";
import { executeTasks } from "@/lib/hydration/engine";
import { createDriverUpdateProfile } from "@/lib/hydration/policyCreators";
import type { ExecutionContext } from "@/lib/hydration/types";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import { HYDRATION_MARKER, configureImportPrefix, hasNotificationTemplateMarker } from "@/lib/utils/hydrationMarker";
import type { AppProtectionPolicy } from "@/types/graph";
import type { HydrationTask, TaskCategory } from "@/types/hydration";
import { serveCachedObjects } from "../../helpers/tenantObjectReads";

/**
 * In strict prefix mode a tenant object is the run's own only when its name is the run's name
 * exactly. A name that keeps the run prefix but differs in case or punctuation belongs to
 * someone else: it is never deleted, and never taken as the result of a lost create.
 */
const SMOKE = "[smokeweb] ";
const NAME = `${SMOKE}Windows: Corporate Devices`;
const LOOK_ALIKES = [
  ["case", `${SMOKE}windows: corporate devices`],
  ["punctuation", `${SMOKE}Windows Corporate Devices`],
] as const;

function deleteTask(category: TaskCategory, itemName = NAME): HydrationTask {
  return { id: `${category}-${itemName}`, category, operation: "delete", itemName, status: "pending" };
}

function deleteContext(overrides: Partial<ExecutionContext>): ExecutionContext {
  return serveCachedObjects({
    client: {
      get: vi.fn().mockResolvedValue({ value: [] }),
      getCollection: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as ExecutionContext["client"],
    operationMode: "delete",
    isPreview: false,
    stopOnFirstError: false,
    ...overrides,
  });
}

/** POST answers 500 (a lost create) and the collection read answers `list`. */
async function postWithLostResponse(list: unknown[], name: string): Promise<{ value?: unknown; error?: Error }> {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? new Response(JSON.stringify({ error: { code: "InternalServerError", message: "Failed" } }), { status: 500 })
        : new Response(JSON.stringify({ value: list }), { status: 200 })
    )
  );
  const client = createGraphClient({ getToken: async () => "app-only-token" });
  const result = client.post("/deviceManagement/assignmentFilters", { displayName: name }).then(
    (value) => ({ value }),
    (error: Error) => ({ error })
  );
  await vi.runAllTimersAsync();
  return result;
}

describe("strict prefix: only an exact name is the run's own", () => {
  let resetPrefix: () => void;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });
  });

  afterEach(() => {
    resetPrefix();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(LOOK_ALIKES)("a name that differs in %s", (_kind, lookAlike) => {
    it("is not deleted", async () => {
      const context = deleteContext({
        cachedIntuneGroups: [{ id: "look-alike", displayName: lookAlike, description: HYDRATION_MARKER }] as never,
      });

      await expect(resolveDeleteTarget(deleteTask("groups"), context)).resolves.toMatchObject({ action: "skip" });
    });

    it("is not deleted as a Conditional Access policy", async () => {
      const context = deleteContext({
        cachedConditionalAccessPolicies: [{ id: "look-alike", displayName: lookAlike, state: "disabled" }] as never,
      });

      await expect(resolveDeleteTarget(deleteTask("conditionalAccess"), context)).resolves.toMatchObject({ action: "skip" });
    });

    it("is not a notification template of the kit", () => {
      expect(hasNotificationTemplateMarker(lookAlike, [NAME])).toBe(false);
    });

    it("is not found as an enrollment object to delete", async () => {
      const getCollection = vi.fn().mockResolvedValue([
        { id: "look-alike", displayName: lookAlike, name: lookAlike, technologies: "enrollment", description: HYDRATION_MARKER,
          "@odata.type": "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration" },
      ]);
      const client = { getCollection } as unknown as GraphClient;

      await expect(findEnrollmentProfileForDelete(client, NAME, "autopilot")).resolves.toBeNull();
      await expect(findEnrollmentProfileForDelete(client, NAME, "esp")).resolves.toBeNull();
      await expect(findEnrollmentProfileForDelete(client, NAME, "devicePreparation")).resolves.toBeNull();
    });

    it("does not make an enrollment profile count as existing", async () => {
      const getCollection = vi.fn().mockResolvedValue([{ id: "look-alike", displayName: lookAlike, description: HYDRATION_MARKER }]);

      await expect(
        enrollmentProfileExists({ getCollection } as unknown as GraphClient, {
          "@odata.type": "#microsoft.graph.azureADWindowsAutopilotDeploymentProfile",
          displayName: NAME,
        } as never)
      ).resolves.toBe(false);
    });

    it("is not found as a compliance script to delete", async () => {
      const getCollection = vi.fn().mockResolvedValue([{ id: "look-alike", displayName: lookAlike, description: HYDRATION_MARKER }]);

      await expect(findComplianceScriptForDelete({ getCollection } as unknown as GraphClient, NAME)).resolves.toBeNull();
    });

    it("is not taken as the object of a create whose response was lost", async () => {
      await expect(postWithLostResponse([{ id: "look-alike", displayName: lookAlike }], NAME)).resolves.toMatchObject({
        error: { message: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) },
      });
    });

    it("is not taken as a recovered App Protection policy", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) =>
          init?.method === "POST"
            ? new Response(JSON.stringify({ error: { code: "InternalServerError", message: "Failed" } }), { status: 500 })
            : new Response(
                JSON.stringify({
                  value: url.includes("/ios")
                    ? [{ id: "look-alike", displayName: lookAlike, description: HYDRATION_MARKER }]
                    : [],
                }),
                { status: 200 }
              )
        )
      );
      const client = createGraphClient({ getToken: async () => "app-only-token" });
      const template = { "@odata.type": "#microsoft.graph.iosManagedAppProtection", displayName: NAME, description: HYDRATION_MARKER };

      const result = createAppProtectionPolicy(client, template as AppProtectionPolicy).then(
        (value) => ({ value }),
        (error: Error) => ({ error })
      );
      await vi.runAllTimersAsync();

      await expect(result).resolves.toMatchObject({
        error: { message: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) },
      });
    });

    it("does not make a compliance policy count as created", async () => {
      const getCollection = vi.fn().mockResolvedValue([{ id: "look-alike", displayName: lookAlike }]);

      await expect(compliancePolicyExists({ getCollection } as unknown as GraphClient, NAME)).resolves.toBe(false);
    });

    it("does not give its ID to a driver update profile created without an ID", async () => {
      const client = {
        post: vi.fn().mockResolvedValue({}),
        getCollection: vi.fn().mockResolvedValue([{ id: "look-alike", displayName: lookAlike }]),
      } as unknown as GraphClient;

      await expect(createDriverUpdateProfile(client, { displayName: NAME, description: "" })).resolves.toEqual({ id: "" });
    });
  });

  it.each([
    ["groups", "cachedIntuneGroups", { membershipRule: '(device.deviceOSType -eq "Windows")' }],
    ["filters", "cachedFilters", { platform: "windows10AndLater", rule: '(device.osVersion -startsWith "10.0")' }],
  ] as const)("does not update a %s look-alike that has the marker", async (category, cacheKey, templateFields) => {
    const lookAlike = { id: "look-alike", displayName: LOOK_ALIKES[0][1], description: HYDRATION_MARKER, rule: "old", membershipRule: "old" };
    cacheTemplates(category, [{ displayName: NAME, description: "d", ...templateFields }]);
    const requests: Array<{ method: string; url: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push({ method: init?.method ?? "GET", url });
        if (url.endsWith("/$batch")) {
          const { requests: batch } = JSON.parse(String(init?.body)) as { requests: Array<{ id: string }> };
          return new Response(JSON.stringify({ responses: batch.map(({ id }) => ({ id, status: 201, body: { id: "own" } })) }), { status: 200 });
        }
        if (init?.method === "POST") return new Response(JSON.stringify({ id: "own" }), { status: 201 });
        return new Response(JSON.stringify(url.includes("look-alike") ? lookAlike : { value: [] }), { status: 200 });
      })
    );
    const tasks: HydrationTask[] = [{ id: "t", category, operation: "create", itemName: NAME, status: "pending" }];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let done = false;
      executeTasks(tasks, {
        client: createGraphClient({ getToken: async () => "app-only-token" }),
        operationMode: "create",
        isPreview: false,
        stopOnFirstError: false,
        updateExisting: true,
        [cacheKey]: [lookAlike],
      } as ExecutionContext).finally(() => (done = true));
      while (!done) await vi.advanceTimersByTimeAsync(1000);
    } finally {
      clearCategoryCache(category);
    }

    expect(requests.filter((request) => request.method === "PATCH")).toEqual([]);
    expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "own" } });
  });

  it("deletes the object with the exact name", async () => {
    const context = deleteContext({
      cachedIntuneGroups: [
        { id: "look-alike", displayName: LOOK_ALIKES[0][1], description: HYDRATION_MARKER },
        { id: "own", displayName: NAME, description: HYDRATION_MARKER },
      ] as never,
    });

    await expect(resolveDeleteTarget(deleteTask("groups"), context)).resolves.toMatchObject({
      action: "delete",
      target: { id: "own" },
    });
  });

  it("takes the object with the exact name after a lost create", async () => {
    const list = [{ id: "look-alike", displayName: LOOK_ALIKES[0][1] }, { id: "own", displayName: NAME }];

    await expect(postWithLostResponse(list, NAME)).resolves.toMatchObject({ value: { id: "own" } });
  });
});

describe("guard: without strict prefix mode, names still match without case", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("deletes a kit group whose name differs in case", async () => {
    const context = deleteContext({
      cachedIntuneGroups: [{ id: "kit", displayName: "[IHD] all windows devices", description: HYDRATION_MARKER }] as never,
    });

    await expect(resolveDeleteTarget(deleteTask("groups", "[IHD] All Windows Devices"), context)).resolves.toMatchObject({
      action: "delete",
      target: { id: "kit" },
    });
  });

  it("takes an object whose name differs in case after a lost create", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(
      postWithLostResponse([{ id: "kit", displayName: "[IHD] windows devices" }], "[IHD] Windows Devices")
    ).resolves.toMatchObject({ value: { id: "kit" } });
  });
});
