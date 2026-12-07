import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAppProtectionPolicy } from "@/lib/graph/appProtection";
import { OUTCOME_UNKNOWN_NOT_FOUND, createGraphClient, type GraphClient } from "@/lib/graph/client";
import { compliancePolicyExists } from "@/lib/graph/compliance";
import { createDriverUpdateProfile } from "@/lib/hydration/policyCreators";
import { executeComplianceTask } from "@/lib/hydration/taskExecutors/complianceTask";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import { HYDRATION_MARKER, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import type { AppProtectionPolicy } from "@/types/graph";

/**
 * Reads after a create error or a create without an ID look for the new object by name.
 * In strict prefix mode a name that only matches without case (a pre-existing object) is never taken.
 */
describe("strict prefix: name lookups after a create", () => {
  let resetPrefix: () => void;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetPrefix = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });
  });

  afterEach(() => {
    resetPrefix();
    clearCategoryCache("compliance");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("recovers an App Protection create only with a policy that has the run prefix", async () => {
    const template = {
      "@odata.type": "#microsoft.graph.iosManagedAppProtection",
      displayName: "[smoke-web] iOS App Protection",
      description: HYDRATION_MARKER,
    } as AppProtectionPolicy;
    const postError = new Error("[503] Service unavailable");
    const lookAlike = { id: "pre-existing", displayName: "[SMOKE-WEB] iOS App Protection", description: HYDRATION_MARKER };
    const own = { id: "created", displayName: "[smoke-web] iOS App Protection", description: HYDRATION_MARKER };
    const client = (ios: unknown[]) =>
      ({
        postNoRetry: vi.fn().mockRejectedValue(postError),
        getCollection: vi.fn().mockImplementation(async (endpoint: string) => (endpoint.includes("/ios") ? ios : [])),
      }) as unknown as GraphClient;

    await expect(createAppProtectionPolicy(client([lookAlike]), template)).rejects.toBe(postError);
    await expect(createAppProtectionPolicy(client([lookAlike, own]), template)).resolves.toMatchObject({ id: "created" });
  });

  it("verifies a create with an unknown outcome only with an object that has the run prefix", async () => {
    vi.useFakeTimers();
    const name = "[smoke-web] Windows - Dell Devices";
    const lookAlike = { id: "pre-existing", displayName: "[SMOKE-WEB] Windows - Dell Devices" };
    const createWithList = async (list: unknown[]) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) =>
          init?.method === "POST"
            ? new Response(JSON.stringify({ error: { code: "InternalServerError", message: "Failed" } }), { status: 500 })
            : new Response(JSON.stringify({ value: list }), { status: 200 })
        )
      );
      const client = createGraphClient({ getToken: async () => "app-only-token" });
      const created = client.post("/deviceManagement/assignmentFilters", { displayName: name }).then(
        (value) => ({ value }),
        (error: Error) => ({ error })
      );
      await vi.runAllTimersAsync();
      return created;
    };

    try {
      await expect(createWithList([lookAlike])).resolves.toMatchObject({ error: { message: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) } });
      await expect(createWithList([lookAlike, { id: "created", displayName: name }])).resolves.toMatchObject({ value: { id: "created" } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not count a compliance policy without the run prefix as created", async () => {
    const getCollection = vi.fn().mockResolvedValue([{ id: "pre-existing", displayName: "[SMOKE-WEB] Windows Compliance Policy" }]);

    await expect(
      compliancePolicyExists({ getCollection } as unknown as GraphClient, "[smoke-web] Windows Compliance Policy")
    ).resolves.toBe(false);
  });

  it("does not take the ID of a driver update profile without the run prefix", async () => {
    const client = {
      post: vi.fn().mockResolvedValue({}),
      get: vi.fn().mockResolvedValue({ value: [{ id: "pre-existing", displayName: "[SMOKE-WEB] Windows Drivers" }] }),
    } as unknown as GraphClient;

    await expect(
      createDriverUpdateProfile(client, { displayName: "[smoke-web] Windows Drivers", description: "" })
    ).resolves.toEqual({ id: "" });
  });

  it("does not take the ID of a compliance policy without the run prefix after a 504", async () => {
    vi.useFakeTimers();
    const name = "[smoke-web] Windows Compliance Policy";
    cacheTemplates("compliance", [
      { "@odata.type": "#microsoft.graph.windows10CompliancePolicy", displayName: name, description: HYDRATION_MARKER },
    ]);
    const list = [
      { id: "pre-existing", displayName: "[SMOKE-WEB] Windows Compliance Policy" },
      { id: "created", displayName: name },
    ];
    const client = {
      postNoRetry: vi.fn().mockRejectedValue(new Error("[504] Gateway Timeout")),
      getCollection: vi.fn().mockResolvedValue(list),
      get: vi.fn().mockResolvedValue({ value: list }),
    } as unknown as GraphClient;

    const result = executeComplianceTask(
      { id: "task-1", category: "compliance", operation: "create", itemName: name, status: "pending" },
      { client, operationMode: "create", isPreview: false, stopOnFirstError: false, cachedCompliancePolicies: [] }
    );
    await vi.runAllTimersAsync();

    await expect(result).resolves.toMatchObject({ success: true, createdId: "created" });
  });
});
