/**
 * The tenant objects that a preview delete would delete. The task names say nothing here: in
 * strict mode every task name has the prefix (executeTasks checks it). So each would-delete task
 * is resolved again, after the preview, with the engine's own GET-only lookups on the same
 * execution context, and the check looks at the names of the objects it resolves to.
 */
import { getWin32LobApps, isOwnedWin32App, isWin32AppNameMatch } from "@/lib/graph/win32Apps";
import { resolveDeleteTarget } from "@/lib/hydration/deleteResolver";
import type { ExecutionContext } from "@/lib/hydration/types";
import { getWin32AppTemplateByName } from "@/templates/win32Apps";
import type { HydrationTask } from "@/types/hydration";
import { isSmokeNamed, type DeleteTargetRef } from "./results";

const GRAPH_BASE = "https://graph.microsoft.com";

/**
 * The objects of each task that the preview reported as a delete. For a Win32 app task these are
 * the owned apps with the template name (the delete resolver does not handle Win32 apps). For
 * every other task it is the target of the delete resolver; the resolver keeps the object that a
 * task resolved to before, so it gives the same object as in the preview.
 */
export async function resolveWouldDeleteTargets(
  tasks: HydrationTask[],
  context: ExecutionContext
): Promise<Map<string, DeleteTargetRef[]>> {
  const targets = new Map<string, DeleteTargetRef[]>();
  const wouldDelete = tasks.filter((task) => task.operation === "delete" && task.status === "success");
  let win32Apps: Awaited<ReturnType<typeof getWin32LobApps>> | undefined;
  for (const task of wouldDelete) {
    if (task.category === "win32Apps") {
      const template = getWin32AppTemplateByName(task.itemName);
      if (!template) throw new Error(`No Win32 app template for "${task.itemName}".`);
      win32Apps ??= await getWin32LobApps(context.client);
      const apps = win32Apps.filter((app) => isWin32AppNameMatch(app.displayName, template.displayName) && isOwnedWin32App(app));
      targets.set(
        task.id,
        apps.map((app) => ({ id: app.id, name: app.displayName, url: `${GRAPH_BASE}/beta/deviceAppManagement/mobileApps/${app.id}` }))
      );
      continue;
    }
    const resolution = await resolveDeleteTarget(task, context);
    if (resolution.action !== "delete") {
      throw new Error(`"${task.itemName}" was a delete in the preview, but now resolves to "${resolution.action}".`);
    }
    const { id, name, url, apiVersion } = resolution.target;
    targets.set(task.id, [{ id, name, url: `${GRAPH_BASE}/${apiVersion}${url}` }]);
  }
  const missing = wouldDelete.find((task) => (targets.get(task.id) ?? []).length === 0);
  if (missing) throw new Error(`"${missing.itemName}" was a delete in the preview, but no object resolves for it now.`);
  return targets;
}

/** The names of resolved objects that are not smoke-named for the tag. */
export function findUnsafeTargets(targets: ReadonlyMap<string, DeleteTargetRef[]>, tag: string): string[] {
  return [...targets.values()].flat().filter((target) => !isSmokeNamed(target.name, tag)).map((target) => target.name);
}
