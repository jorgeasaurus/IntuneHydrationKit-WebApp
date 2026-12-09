import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiVersion } from "@/lib/graph/batch";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";
import { createLatencyGraphClient } from "../../helpers/latencyGraphClient";

const { mockSleepWithExecutionControl } = vi.hoisted(() => ({
  mockSleepWithExecutionControl: vi.fn(),
}));

vi.mock("@/lib/hydration/utils", async () => {
  const actual = await vi.importActual("@/lib/hydration/utils");
  return { ...actual, sleepWithExecutionControl: mockSleepWithExecutionControl };
});

import { executeDeletesInParallel } from "@/lib/hydration/parallelDelete";
import { DELETE_RESOLVE_CONCURRENCY, executeDeleteTask } from "@/lib/hydration/deleteResolver";

const MARKER = "Imported by Intune Hydration Kit";
const POLICIES = "/deviceManagement/configurationPolicies";

type Policy = { id: string; name: string; description: string };

function deleteTask(index: number, name = `[IHD] Policy ${index}`): HydrationTask {
  return { id: `task-${index}`, category: "baseline", operation: "delete", itemName: name, status: "pending" };
}

function policies(count: number): Policy[] {
  return Array.from({ length: count }, (_, index) => ({ id: `policy-${index}`, name: `[IHD] Policy ${index}`, description: MARKER }));
}

function deleteContext(
  cache: Policy[],
  graph: ReturnType<typeof createLatencyGraphClient>,
  overrides: Partial<ExecutionContext> = {}
): ExecutionContext {
  return {
    client: graph.client,
    operationMode: "delete",
    isPreview: false,
    stopOnFirstError: false,
    cachedSettingsCatalogPolicies: cache,
    ...overrides,
  };
}

afterEach(() => {
  mockSleepWithExecutionControl.mockReset();
  vi.restoreAllMocks();
});

describe("executeDeletesInParallel resolve step", () => {
  it("resolves up to DELETE_RESOLVE_CONCURRENCY tasks at the same time", async () => {
    expect(DELETE_RESOLVE_CONCURRENCY).toBe(8);
    const cache = policies(40);
    const graph = createLatencyGraphClient({ objects: () => cache });
    const tasks = cache.map((_, index) => deleteTask(index));

    const results = await executeDeletesInParallel(tasks, deleteContext(cache, graph, { isPreview: true }));

    expect(results.every((result) => result.success)).toBe(true);
    // Two GETs per task: the marker re-read and the assignment count.
    expect(graph.getEndpoints).toHaveLength(80);
    expect(graph.maxInFlight()).toBeGreaterThan(1);
    expect(graph.maxInFlight()).toBeLessThanOrEqual(DELETE_RESOLVE_CONCURRENCY);
  });

  it("keeps task order in the results when the reads complete in a random order", async () => {
    const cache = policies(30);
    // Every third policy has an assignment, so the results mix blocked skips and deletes.
    const assigned = (endpoint: string) => /policy-(\d+)\//.exec(endpoint)![1];
    const graph = createLatencyGraphClient({
      objects: () => cache,
      assignments: (endpoint) => (Number(assigned(endpoint)) % 3 === 0 ? [{ id: "assignment" }] : []),
      maxDelayMs: 10,
    });
    const tasks = cache.map((_, index) => deleteTask(index));

    const results = await executeDeletesInParallel(tasks, deleteContext(cache, graph));

    const blocked = tasks.filter((_, index) => index % 3 === 0);
    const deleted = tasks.filter((_, index) => index % 3 !== 0);
    expect(results.map((result) => result.task)).toEqual([...blocked, ...deleted]);
    expect(results.slice(0, blocked.length).every((result) => result.skipKind === "blocked")).toBe(true);
    expect(graph.deleteEndpoints).toEqual(deleted.map((task) => `${POLICIES}/policy-${task.id.slice(5)}`));
  });

  it("gives tasks with the same name the same objects as the sequential resolver", async () => {
    const sameName = "[IHD] Duplicate";
    const duplicates = (): Policy[] =>
      ["a", "b", "c"].map((suffix) => ({ id: `dup-${suffix}`, name: sameName, description: MARKER }));
    const tasks = () => [0, 1, 2].map((index) => deleteTask(index, sameName));

    const sequentialCache = duplicates();
    const sequentialGraph = createLatencyGraphClient({ objects: () => sequentialCache, maxDelayMs: 10 });
    const sequentialContext = deleteContext(sequentialCache, sequentialGraph);
    for (const task of tasks()) {
      expect(await executeDeleteTask(task, sequentialContext)).toMatchObject({ success: true });
    }

    const parallelCache = duplicates();
    const parallelGraph = createLatencyGraphClient({ objects: () => parallelCache, maxDelayMs: 10 });
    const results = await executeDeletesInParallel(tasks(), deleteContext(parallelCache, parallelGraph));

    expect(results.every((result) => result.success)).toBe(true);
    expect(parallelGraph.deleteEndpoints).toEqual(sequentialGraph.deleteEndpoints);
    expect(parallelGraph.deleteEndpoints).toEqual([`${POLICIES}/dup-a`, `${POLICIES}/dup-b`, `${POLICIES}/dup-c`]);
  });

  it("blocks only the task whose marker re-read or assignment read fails", async () => {
    const cache = policies(12);
    const graph = createLatencyGraphClient({
      objects: () => cache,
      fail: (endpoint) => {
        if (endpoint === `${POLICIES}/policy-3`) return Object.assign(new Error("[500] marker read"), { status: 500 });
        if (endpoint === `${POLICIES}/policy-7/assignments`) return Object.assign(new Error("[503] assignment read"), { status: 503 });
        return undefined;
      },
    });
    const tasks = cache.map((_, index) => deleteTask(index));

    const results = await executeDeletesInParallel(tasks, deleteContext(cache, graph));

    const failed = results.filter((result) => !result.success);
    expect(failed.map((result) => result.task.id)).toEqual(["task-3", "task-7"]);
    expect(failed.every((result) => !result.skipped && /Safety checks did not complete/.test(result.error ?? ""))).toBe(true);
    expect(graph.deleteEndpoints).toHaveLength(10);
    expect(graph.deleteEndpoints).not.toContain(`${POLICIES}/policy-3`);
    expect(graph.deleteEndpoints).not.toContain(`${POLICIES}/policy-7`);
  });

  it("starts no resolve after a cancel and marks every task cancelled", async () => {
    const cache = policies(20);
    const release: Array<() => void> = [];
    let cancelled = false;
    const graph = createLatencyGraphClient({ objects: () => cache });
    const originalGet = graph.client.get.bind(graph.client);
    (graph.client as unknown as { get: unknown }).get = vi.fn(
      (endpoint: string, version?: ApiVersion) =>
        new Promise((resolve, reject) => {
          release.push(() => originalGet(endpoint, version).then(resolve, reject));
        })
    );
    const tasks = cache.map((_, index) => deleteTask(index));

    const execution = executeDeletesInParallel(tasks, deleteContext(cache, graph, { shouldCancel: () => cancelled }));
    await vi.waitFor(() => expect(release).toHaveLength(DELETE_RESOLVE_CONCURRENCY));
    cancelled = true;
    const settle = setInterval(() => release.splice(0).forEach((next) => next()), 1);
    const results = await execution;
    clearInterval(settle);

    const startedIds = new Set(graph.getEndpoints.map((endpoint) => /policy-(\d+)/.exec(endpoint)![1]));
    expect([...startedIds].map(Number).every((index) => index < DELETE_RESOLVE_CONCURRENCY)).toBe(true);
    expect(graph.deleteEndpoints).toEqual([]);
    expect(results).toHaveLength(20);
    expect(results.every((result) => result.skipKind === "cancelled")).toBe(true);
    expect(results.map((result) => result.task)).toEqual(tasks);
  });

  it("starts no resolve while paused and completes every task in order after resume", async () => {
    const cache = policies(20);
    let paused = false;
    const pauseWaits: boolean[] = [];
    const graph = createLatencyGraphClient({ objects: () => cache });
    const originalGet = graph.client.get.bind(graph.client);
    (graph.client as unknown as { get: unknown }).get = vi.fn((endpoint: string, version?: ApiVersion) => {
      if (endpoint === `${POLICIES}/policy-0`) paused = true;
      return originalGet(endpoint, version);
    });
    const tasks = cache.map((_, index) => deleteTask(index));

    const execution = executeDeletesInParallel(
      tasks,
      deleteContext(cache, graph, {
        isPreview: true,
        shouldPause: () => paused,
        onPauseWait: (waiting) => pauseWaits.push(waiting),
      })
    );
    await vi.waitFor(() => expect(pauseWaits).toContain(true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const startedWhilePaused = new Set(graph.getEndpoints.map((endpoint) => Number(/policy-(\d+)/.exec(endpoint)![1])));
    paused = false;
    const results = await execution;

    expect([...startedWhilePaused].every((index) => index < DELETE_RESOLVE_CONCURRENCY)).toBe(true);
    expect(results.map((result) => result.task)).toEqual(tasks);
    expect(results.every((result) => result.success)).toBe(true);
    // Each wait that starts also ends, so the run records one pause.
    expect(pauseWaits.filter((waiting) => waiting)).toHaveLength(pauseWaits.filter((waiting) => !waiting).length);
  });

  it("reports resolve progress in the status and in the console", async () => {
    const cache = policies(120);
    const graph = createLatencyGraphClient({ objects: () => cache, maxDelayMs: 0 });
    const tasks = cache.map((_, index) => deleteTask(index));
    const messages: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await executeDeletesInParallel(
      tasks,
      deleteContext(cache, graph, { isPreview: true, onStatusUpdate: (message) => messages.push(message.message) })
    );

    expect(messages).toContain("Checking assignments: 120/120 items...");
    const lines = log.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain("[FastDelete] Resolved 50/120");
    expect(lines).toContain("[FastDelete] Resolved 100/120");
    expect(lines).toContain("[FastDelete] Resolved 120/120");
  });
});

describe("executeDeletesInParallel delete step", () => {
  it("does not wait between batches in preview", async () => {
    const cache = policies(10);
    const graph = createLatencyGraphClient({ objects: () => cache, maxDelayMs: 0 });

    const results = await executeDeletesInParallel(
      cache.map((_, index) => deleteTask(index)),
      deleteContext(cache, graph, { isPreview: true })
    );

    expect(results.every((result) => result.success)).toBe(true);
    expect(graph.deleteEndpoints).toEqual([]);
    expect(mockSleepWithExecutionControl).not.toHaveBeenCalled();
  });

  it("still waits between the batches of a live delete", async () => {
    mockSleepWithExecutionControl.mockResolvedValue("completed");
    const cache = policies(10);
    const graph = createLatencyGraphClient({ objects: () => cache, maxDelayMs: 0 });

    await executeDeletesInParallel(cache.map((_, index) => deleteTask(index)), deleteContext(cache, graph));

    // 10 deletes in batches of 6: a wait after each batch except the last.
    expect(mockSleepWithExecutionControl).toHaveBeenCalledTimes(1);
    expect(mockSleepWithExecutionControl).toHaveBeenCalledWith(500, expect.anything());
    expect(graph.deleteEndpoints).toHaveLength(10);
  });

  it("sends at most 6 DELETE requests at the same time and waits 500 ms between live batches", async () => {
    mockSleepWithExecutionControl.mockResolvedValue("completed");
    const cache = policies(20);
    const graph = createLatencyGraphClient({ objects: () => cache });

    const results = await executeDeletesInParallel(cache.map((_, index) => deleteTask(index)), deleteContext(cache, graph));

    expect(results.every((result) => result.success)).toBe(true);
    expect(graph.deleteEndpoints).toHaveLength(20);
    expect(graph.maxDeletesInFlight()).toBeGreaterThan(3);
    expect(graph.maxDeletesInFlight()).toBeLessThanOrEqual(6);
    // 20 deletes in batches of 6: a 500 ms wait after each batch except the last.
    expect(mockSleepWithExecutionControl.mock.calls.map(([ms]) => ms)).toEqual([500, 500, 500]);
  });
});
