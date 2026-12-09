import type { HydrationTask } from "@/types/hydration";
import type { ExecutionContext } from "./types";
import { findBaselineTemplate } from "./utils";

/**
 * Put the ID of the object that a successful live create made on the task.
 * The dashboard and the saved run record use it for the admin portal link.
 * Preview runs, delete tasks, and tasks without an ID get nothing.
 * Call this before `onTaskComplete`, so that the link shows when the task ends.
 */
export function recordCreatedObject(
  task: HydrationTask,
  createdId: string | undefined,
  context: Pick<ExecutionContext, "isPreview" | "cachedBaselineTemplates">,
): void {
  if (!createdId || context.isPreview || task.operation !== "create" || task.status !== "success") return;
  const policyType = task.category === "baseline"
    ? findBaselineTemplate(task, context as ExecutionContext)?._oibPolicyType || undefined
    : undefined;
  task.createdObject = policyType ? { id: createdId, policyType } : { id: createdId };
}
