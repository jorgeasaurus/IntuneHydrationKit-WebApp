import { describe, expect, it, vi } from "vitest";

import { DELETE_RESOLVE_CONCURRENCY } from "@/lib/hydration/deleteResolver";
import type { ExecutionContext } from "@/lib/hydration/types";
import { getWin32AppTemplates } from "@/templates/win32Apps";
import type { HydrationTask } from "@/types/hydration";
import { resolveWouldDeleteTargets } from "../../../scripts/smoke/deletePlan";
import { createLatencyGraphClient } from "../../helpers/latencyGraphClient";

const MARKER = "Imported by Intune Hydration Kit";
const POLICY_URL = "https://graph.microsoft.com/beta/deviceManagement/configurationPolicies";

function previewedTask(index: number, category: HydrationTask["category"] = "baseline"): HydrationTask {
  return { id: `task-${index}`, category, operation: "delete", itemName: `[IHD] Policy ${index}`, status: "success" };
}

function planContext(count: number, options: { unmarked?: number[] } = {}) {
  const cache = Array.from({ length: count }, (_, index) => ({ id: `policy-${index}`, name: `[IHD] Policy ${index}`, description: MARKER }));
  // The re-read gives the object without the marker, so the task now resolves to a skip.
  const current = cache.map((policy, index) => (options.unmarked?.includes(index) ? { ...policy, description: "" } : policy));
  const graph = createLatencyGraphClient({ objects: () => current, maxDelayMs: 6 });
  const context: ExecutionContext = {
    client: graph.client,
    operationMode: "delete",
    isPreview: true,
    stopOnFirstError: false,
    cachedSettingsCatalogPolicies: cache,
  };
  return { context, graph };
}

describe("resolveWouldDeleteTargets", () => {
  it("resolves the targets with bounded concurrency and keeps task order", async () => {
    const { context, graph } = planContext(30);
    const tasks = Array.from({ length: 30 }, (_, index) => previewedTask(index));

    const targets = await resolveWouldDeleteTargets(tasks, context);

    expect([...targets.keys()]).toEqual(tasks.map((task) => task.id));
    expect(targets.get("task-4")).toEqual([{ id: "policy-4", name: "[IHD] Policy 4", url: `${POLICY_URL}/policy-4` }]);
    expect(graph.maxInFlight()).toBeGreaterThan(1);
    expect(graph.maxInFlight()).toBeLessThanOrEqual(DELETE_RESOLVE_CONCURRENCY);
  });

  it("throws the error of the first task in task order", async () => {
    const { context } = planContext(20, { unmarked: [5, 12] });
    const tasks = Array.from({ length: 20 }, (_, index) => previewedTask(index));

    await expect(resolveWouldDeleteTargets(tasks, context)).rejects.toThrow(
      '"[IHD] Policy 5" was a delete in the preview, but now resolves to "skip".'
    );
  });

  it("throws for a Win32 app task without a template when it is the first error", async () => {
    const { context } = planContext(10, { unmarked: [6] });
    const tasks = Array.from({ length: 10 }, (_, index) => previewedTask(index));
    tasks[3] = { ...previewedTask(3, "win32Apps"), itemName: "No Such App" };

    await expect(resolveWouldDeleteTargets(tasks, context)).rejects.toThrow('No Win32 app template for "No Such App".');
  });

  it("ignores tasks that the preview did not report as a delete", async () => {
    const { context, graph } = planContext(3);
    const tasks = [previewedTask(0), { ...previewedTask(1), status: "skipped" as const, skipKind: "noOp" as const }, previewedTask(2)];

    const targets = await resolveWouldDeleteTargets(tasks, context);

    expect([...targets.keys()]).toEqual(["task-0", "task-2"]);
    expect(graph.getEndpoints.some((endpoint) => endpoint.includes("policy-1"))).toBe(false);
  });

  it("reads the Win32 app list once for all Win32 app tasks", async () => {
    const { context } = planContext(0);
    const getCollection = vi.mocked(context.client.getCollection);
    getCollection.mockResolvedValue([]);
    const tasks = getWin32AppTemplates()
      .slice(0, 3)
      .map((template, index) => ({ ...previewedTask(index, "win32Apps"), itemName: template.displayName }));

    // No owned app is in the list, so the plan has no object for the first task.
    await expect(resolveWouldDeleteTargets(tasks, context)).rejects.toThrow(
      `"${tasks[0].itemName}" was a delete in the preview, but no object resolves for it now.`
    );
    expect(getCollection).toHaveBeenCalledTimes(1);
  });
});
