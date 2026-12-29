import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BatchConfiguration } from "@/lib/config/batchConfig";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { GroupTemplate } from "@/lib/templates/loader";
import type { HydrationTask } from "@/types/hydration";
import { OUTCOME_UNKNOWN_NO_NAME, OUTCOME_UNKNOWN_NOT_FOUND, OUTCOME_UNKNOWN_UNVERIFIED } from "@/lib/graph/client";
import { MAX_RETRIES } from "@/lib/utils/retry";

const { mockGetCachedTemplates, mockGetBatchConfig, mockSleepWithExecutionControl, mockWaitWhilePaused } =
  vi.hoisted(() => ({
    mockGetCachedTemplates: vi.fn(),
    mockGetBatchConfig: vi.fn(),
    mockSleepWithExecutionControl: vi.fn(),
    mockWaitWhilePaused: vi.fn(),
  }));

vi.mock("@/lib/templates/loader", async () => {
  const actual = await vi.importActual("@/lib/templates/loader");
  return { ...actual, getCachedTemplates: mockGetCachedTemplates };
});

vi.mock("@/lib/config/batchConfig", async () => {
  const actual = await vi.importActual("@/lib/config/batchConfig");
  return { ...actual, getBatchConfig: mockGetBatchConfig };
});

vi.mock("@/lib/hydration/utils", async () => {
  const actual = await vi.importActual("@/lib/hydration/utils");
  return {
    ...actual,
    sleepWithExecutionControl: mockSleepWithExecutionControl,
    waitWhilePaused: mockWaitWhilePaused,
  };
});

import { executeTasksInBatches } from "@/lib/hydration/batchExecutor";

const config: BatchConfiguration = {
  defaultBatchSize: 20,
  delayBetweenBatches: 1000,
  enableBatching: true,
};

const GROUP_NAMES = ["[IHD] Group A", "[IHD] Group B"];

function groupTemplate(displayName: string): GroupTemplate {
  return { displayName, description: "d", membershipRule: '(device.deviceOSType -eq "Windows")' };
}

function task(index: number): HydrationTask {
  return { id: `t-${index}`, category: "groups", operation: "create", itemName: GROUP_NAMES[index], status: "pending" };
}

function httpError(status: number, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`[${status}] Graph error`), { status, ...extra });
}

function created(id: string, displayName: string) {
  return { id: `req-${id}`, status: 201, headers: {}, body: { id: `group-${id}`, displayName } };
}

function createContext(client: Record<string, unknown>): ExecutionContext {
  return {
    client: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), getCollection: vi.fn(), ...client } as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedIntuneGroups: [],
    onStatusUpdate: vi.fn(),
  };
}

describe("batch create resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockGetBatchConfig.mockReturnValue(config);
    mockSleepWithExecutionControl.mockResolvedValue("completed");
    mockWaitWhilePaused.mockResolvedValue("resumed");
    mockGetCachedTemplates.mockImplementation((category?: string) =>
      category === "groups" ? GROUP_NAMES.map(groupTemplate) : undefined
    );
  });

  describe("outer $batch failure", () => {
    it("retries the whole batch after an outer 429, honours Retry-After and slows the next batches", async () => {
      mockGetBatchConfig.mockReturnValue({ ...config, defaultBatchSize: 1 });
      const batch = vi
        .fn()
        .mockRejectedValueOnce(httpError(429, { retryAfterMs: 5000 }))
        .mockResolvedValueOnce({ responses: [created("0", GROUP_NAMES[0])] })
        .mockResolvedValueOnce({ responses: [{ ...created("1", GROUP_NAMES[1]), id: "req-1" }] });
      const context = createContext({ batch });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(results.map((r) => r.success)).toEqual([true, true]);
      expect(batch).toHaveBeenCalledTimes(3);
      expect(mockSleepWithExecutionControl).toHaveBeenNthCalledWith(1, 5000, context);
      // The throttle state doubles the delay before the next batch.
      expect(mockSleepWithExecutionControl).toHaveBeenNthCalledWith(2, 2000, context);
    });

    it("retries an outer 503 and fails the chunk after MAX_RETRIES retries", async () => {
      const batch = vi.fn().mockRejectedValue(httpError(503));
      const findCreatedObjects = vi.fn();
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(batch).toHaveBeenCalledTimes(4);
      expect(findCreatedObjects).not.toHaveBeenCalled();
      expect(results).toEqual([
        expect.objectContaining({ success: false, skipped: false, error: expect.stringContaining("[503]") }),
        expect.objectContaining({ success: false, skipped: false, error: expect.stringContaining("[503]") }),
      ]);
    });

    it("does not resend after an outer network error; it reads the tenant and keeps found objects", async () => {
      const batch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      const findCreatedObjects = vi.fn().mockResolvedValue([{ id: "group-a", displayName: GROUP_NAMES[0] }, undefined]);
      const context = createContext({ batch, findCreatedObjects });
      const tasks = [task(0), task(1)];

      const results = await executeTasksInBatches(tasks, context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledWith(
        "/groups",
        [expect.objectContaining({ displayName: GROUP_NAMES[0] }), expect.objectContaining({ displayName: GROUP_NAMES[1] })],
        "v1.0"
      );
      expect(results[0]).toEqual(expect.objectContaining({ task: tasks[0], success: true, createdId: "group-a" }));
      expect(results[1]).toEqual(
        expect.objectContaining({ task: tasks[1], success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) })
      );
      expect(results[1].error).toContain("Failed to fetch");
      expect(context.cachedIntuneGroups).toEqual([expect.objectContaining({ id: "group-a" })]);
    });

    it("fails with an 'outcome unknown' message when the tenant cannot be read after an outer network error", async () => {
      const batch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      const findCreatedObjects = vi.fn().mockRejectedValue(httpError(403));
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(results[0]).toEqual(
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_UNVERIFIED) })
      );
    });

    it("fails the chunk at once on an outer 400 (Graph did not process it)", async () => {
      const batch = vi.fn().mockRejectedValue(httpError(400));
      const findCreatedObjects = vi.fn();
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).not.toHaveBeenCalled();
      expect(results[0]).toEqual(expect.objectContaining({ success: false, error: "[400] Graph error" }));
    });
  });

  it("keeps the per-request retries after the outer request used its own retries", async () => {
    mockGetBatchConfig.mockReturnValue({ ...config, defaultBatchSize: 1 });
    const throttled = { id: "req-0", status: 429, headers: { "Retry-After": "1" }, body: { error: { message: "Throttled" } } };
    const batch = vi
      .fn()
      .mockRejectedValueOnce(httpError(429))
      .mockRejectedValueOnce(httpError(429))
      .mockRejectedValueOnce(httpError(429))
      .mockResolvedValueOnce({ responses: [throttled] })
      .mockResolvedValueOnce({ responses: [created("0", GROUP_NAMES[0])] });
    const context = createContext({ batch });

    const results = await executeTasksInBatches([task(0)], context);

    expect(batch).toHaveBeenCalledTimes(5);
    expect(results).toEqual([expect.objectContaining({ success: true })]);
  });

  describe("per-request responses", () => {
    it("does not resend a create after a 504; a found object counts as created", async () => {
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 504, headers: {}, body: { error: { message: "Gateway timeout" } } },
          { id: "req-1", status: 500, headers: {}, body: { error: { message: "Internal" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([{ id: "group-a", displayName: GROUP_NAMES[0] }, undefined]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({ success: true, createdId: "group-a" }),
        expect.objectContaining({ success: false, error: expect.stringMatching(/^Internal \(Outcome unknown/) }),
      ]);
    });

    it("resends only the request that got 503 with Retry-After", async () => {
      const batch = vi
        .fn()
        .mockResolvedValueOnce({
          responses: [
            created("0", GROUP_NAMES[0]),
            { id: "req-1", status: 503, headers: { "Retry-After": "3" }, body: { error: { message: "Busy" } } },
          ],
        })
        .mockResolvedValueOnce({ responses: [{ ...created("1", GROUP_NAMES[1]), id: "req-1" }] });
      const context = createContext({ batch });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(results.map((r) => r.success)).toEqual([true, true]);
      expect(batch).toHaveBeenCalledTimes(2);
      expect(batch.mock.calls[1][0]).toEqual([expect.objectContaining({ id: "req-1" })]);
      expect(mockSleepWithExecutionControl).toHaveBeenCalledWith(3000, context);
    });

    it("verifies a 503 without Retry-After after the retry backoff and resends immediately without another wait", async () => {
      const events: string[] = [];
      let batchCalls = 0;
      const batch = vi.fn().mockImplementation(async () => {
        batchCalls++;
        events.push(`batch:${batchCalls}`);
        if (batchCalls === 1) {
          return {
            responses: [
              created("0", GROUP_NAMES[0]),
              { id: "req-1", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
            ],
          };
        }
        return { responses: [created("1", GROUP_NAMES[1])] };
      });
      const findCreatedObjects = vi.fn().mockImplementation(async () => {
        events.push("verify");
        return [undefined];
      });
      mockSleepWithExecutionControl.mockImplementation(async (ms: number) => {
        events.push(`sleep:${ms}`);
        return "completed";
      });
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(results.map((r) => r.success)).toEqual([true, true]);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledWith(
        "/groups",
        [expect.objectContaining({ displayName: GROUP_NAMES[1] })],
        "v1.0"
      );
      expect(batch).toHaveBeenCalledTimes(2);
      expect(batch.mock.calls[1][0]).toEqual([expect.objectContaining({ id: "req-1" })]);
      expect(events).toEqual(["batch:1", expect.stringMatching(/^sleep:/), "verify", "batch:2"]);
    });

    it("waits for a sibling 429 Retry-After before verifying a 503 item and skips resending if it appeared during the wait", async () => {
      const events: string[] = [];
      let batchCalls = 0;
      const batch = vi.fn().mockImplementation(async () => {
        batchCalls++;
        events.push(`batch:${batchCalls}`);
        if (batchCalls === 1) {
          return {
            responses: [
              { id: "req-0", status: 429, headers: { "Retry-After": "12" }, body: { error: { message: "Throttled" } } },
              { id: "req-1", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
            ],
          };
        }
        return { responses: [created("0", GROUP_NAMES[0])] };
      });
      const findCreatedObjects = vi.fn().mockImplementation(async () => {
        events.push("verify");
        return [{ id: "group-b", displayName: GROUP_NAMES[1] }];
      });
      mockSleepWithExecutionControl.mockImplementation(async (ms: number) => {
        events.push(`sleep:${ms}`);
        return "completed";
      });
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(results.map((r) => r.success)).toEqual([true, true]);
      expect(events).toEqual(["batch:1", "sleep:12000", "verify", "batch:2"]);
      expect(batch.mock.calls[1][0]).toEqual([expect.objectContaining({ id: "req-0" })]);
    });

    it("waits for a sibling 429 Retry-After, verifies, checks for pause, and then resends both items", async () => {
      const events: string[] = [];
      let batchCalls = 0;
      const batch = vi.fn().mockImplementation(async () => {
        batchCalls++;
        events.push(`batch:${batchCalls}`);
        if (batchCalls === 1) {
          return {
            responses: [
              { id: "req-0", status: 429, headers: { "Retry-After": "12" }, body: { error: { message: "Throttled" } } },
              { id: "req-1", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
            ],
          };
        }
        return { responses: [created("0", GROUP_NAMES[0]), created("1", GROUP_NAMES[1])] };
      });
      const findCreatedObjects = vi.fn().mockImplementation(async () => {
        events.push("verify");
        return [undefined];
      });
      mockSleepWithExecutionControl.mockImplementation(async (ms: number) => {
        events.push(`sleep:${ms}`);
        return "completed";
      });
      mockWaitWhilePaused.mockImplementation(async () => {
        events.push("checkpoint");
        return "resumed";
      });
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(results.map((r) => r.success)).toEqual([true, true]);
      const afterFirstBatch = events.slice(events.indexOf("batch:1"));
      expect(afterFirstBatch.slice(0, 4)).toEqual(["batch:1", "sleep:12000", "verify", "checkpoint"]);
      expect(afterFirstBatch.at(-1)).toBe("batch:2");
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(batch.mock.calls[1][0].map(({ id }: { id: string }) => id).sort()).toEqual(["req-0", "req-1"]);
    });

    it("fails a 503 item without a name to verify and does not resend it", async () => {
      const batch = vi.fn().mockImplementation(async (requests: Array<{ body: Record<string, unknown> }>) => {
        delete requests[0].body.displayName;
        return {
          responses: [
            { id: "req-0", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
          ],
        };
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([undefined]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NO_NAME) }),
      ]);
    });

    it.each([500, 502])("never resends a %i item even when confirmed absent", async (status) => {
      const batch = vi.fn().mockResolvedValue({
        responses: [{ id: "req-0", status, headers: {}, body: { error: { message: "Server error" } } }],
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([undefined]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) }),
      ]);
    });

    it("cancels pending 429 and verified-absent 503 retries when cancelled during post-backoff verification", async () => {
      let cancelled = false;
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 429, headers: { "Retry-After": "1" }, body: { error: { message: "Throttled" } } },
          { id: "req-1", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockImplementation(async () => {
        cancelled = true;
        return [undefined];
      });
      mockWaitWhilePaused.mockImplementation(async () => (cancelled ? "cancelled" : "resumed"));
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(results).toHaveLength(2);
      expect(results.every((r) => r.skipped && r.skipKind === "cancelled")).toBe(true);
    });

    it("recovers a 503 without Retry-After from the tenant without resending", async () => {
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([{ id: "group-a", displayName: GROUP_NAMES[0] }]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(results).toEqual([expect.objectContaining({ success: true, createdId: "group-a" })]);
      expect(context.cachedIntuneGroups).toEqual([expect.objectContaining({ id: "group-a" })]);
    });

    it("fails with OUTCOME_UNKNOWN_UNVERIFIED without resending when tenant verification fails after 503", async () => {
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockRejectedValue(httpError(403));
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_UNVERIFIED) }),
      ]);
    });

    it("fails with OUTCOME_UNKNOWN_NOT_FOUND after MAX_RETRIES when 503 without Retry-After stays absent", async () => {
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 503, headers: {}, body: { error: { code: "UnknownError", message: "UnknownError" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([undefined]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0)], context);

      expect(batch).toHaveBeenCalledTimes(1 + MAX_RETRIES);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1 + MAX_RETRIES);
      expect(results).toEqual([
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) }),
      ]);
    });

    it("never resends a 504 or a missing sub-response even when confirmed absent", async () => {
      const batch = vi.fn().mockResolvedValue({
        responses: [
          { id: "req-0", status: 504, headers: {}, body: { error: { message: "Gateway timeout" } } },
        ],
      });
      const findCreatedObjects = vi.fn().mockResolvedValue([undefined, undefined]);
      const context = createContext({ batch, findCreatedObjects });

      const results = await executeTasksInBatches([task(0), task(1)], context);

      expect(batch).toHaveBeenCalledTimes(1);
      expect(findCreatedObjects).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) }),
        expect.objectContaining({ success: false, error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) }),
      ]);
      expect(results[1].error).toContain("No response received");
    });
  });
});
