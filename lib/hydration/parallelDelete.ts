/* oxlint-disable react-doctor/async-await-in-loop -- parallel delete batches preserve pause, cancellation, and cooldown semantics between chunks. */
/**
 * Parallel Delete Executor for Hydration Tasks
 * Resolves safety checks with bounded concurrency and deletes objects in parallel chunks.
 */

import { mapInOrder } from "@/lib/utils/concurrency";
import { isRunCancelledError } from "@/lib/utils/retry";
import type { HydrationTask } from "@/types/hydration";
import {
  DELETE_RESOLVE_CONCURRENCY,
  DeleteTarget,
  deleteResolutionResult,
  resolveDeleteTarget,
  sendDeleteRequest,
} from "./deleteResolver";
import { getGraphErrorInfo, setTaskGraphError } from "./graphError";
import { markTaskSkipped } from "./taskTransitions";
import type { ExecutionContext, ExecutionResult } from "./types";
import {
  emitStatus,
  markPendingTasksCancelled,
  markPreparedTasksCancelled,
  sleepWithExecutionControl,
  waitWhilePaused,
} from "./utils";

/** Result of the safety checks of one task: the object to delete, or the result of a task that is not deleted. */
type DeleteCheck = { target: DeleteTarget } | { result: ExecutionResult };

const FAST_DELETE_CONFIG = {
  /**
   * Number of concurrent delete requests. In a 2026-12-08 dev-tenant test (200 DELETEs per run),
   * 3 to 15 concurrent requests with the 500 ms wait got no 429. Without the wait, 5 and 10 got 429s.
   */
  parallelRequests: 6,
  /** Delay between batches of parallel requests (ms). Keep it: the runs without it were throttled. */
  delayBetweenBatches: 500,
};

/**
 * Execute DELETE tasks in parallel for maximum speed.
 * Every task is resolved and checked by resolveDeleteTarget, the same function that
 * the sequential executors use, so both paths give the same outcome for a task.
 */
export async function executeDeletesInParallel(
  tasks: HydrationTask[],
  context: ExecutionContext
): Promise<ExecutionResult[]> {
  const results: ExecutionResult[] = [];
  const { parallelRequests, delayBetweenBatches } = FAST_DELETE_CONFIG;

  console.log(`[FastDelete] Starting parallel deletion of ${tasks.length} tasks (${parallelRequests} concurrent)`);
  emitStatus(context, `Preparing ${tasks.length} items for deletion...`, "progress", "delete", "batch");

  const toDelete: Array<{ task: HydrationTask; target: DeleteTarget }> = [];
  const notDeleted: ExecutionResult[] = [];

  // Resolve up to DELETE_RESOLVE_CONCURRENCY tasks at the same time (GET requests only).
  // mapInOrder starts the resolves in task order and gives the results by task index.
  let cancelled = false;
  let resolvedCount = 0;
  const checks = await mapInOrder(
    tasks,
    DELETE_RESOLVE_CONCURRENCY,
    async (task): Promise<DeleteCheck | undefined> => {
      let check: DeleteCheck;
      if (task.category === "conditionalAccess") {
        // Conditional Access deletion must read the policy state again on the sequential path.
        check = {
          result: {
            task,
            success: false,
            skipped: true,
            skipKind: "blocked",
            error: "Conditional Access deletion must use the sequential safety check",
          },
        };
      } else {
        try {
          const resolution = await resolveDeleteTarget(task, context);
          check =
            resolution.action === "delete"
              ? { target: resolution.target }
              : { result: deleteResolutionResult(task, resolution, context.isPreview) };
        } catch (error) {
          if (!isRunCancelledError(error)) throw error;
          cancelled = true;
          return undefined;
        }
        if (context.shouldCancel?.()) {
          cancelled = true;
          return undefined;
        }
      }

      resolvedCount++;
      if (resolvedCount % 10 === 0 || resolvedCount === tasks.length) {
        emitStatus(context, `Checking assignments: ${resolvedCount}/${tasks.length} items...`, "progress", "delete", "batch");
      }
      if (resolvedCount % 50 === 0 || resolvedCount === tasks.length) {
        console.log(`[FastDelete] Resolved ${resolvedCount}/${tasks.length}`);
      }
      return check;
    },
    async () => {
      if (!cancelled && (await waitWhilePaused(context)) === "cancelled") cancelled = true;
      return !cancelled;
    }
  );
  if (cancelled) {
    markPendingTasksCancelled(tasks, results, context);
    return results;
  }
  for (const [index, check] of checks.entries()) {
    const task = tasks[index];
    if (!check || !task) continue;
    if ("target" in check) toDelete.push({ task, target: check.target });
    else notDeleted.push(check.result);
  }

  console.log(`[FastDelete] ${toDelete.length} to delete, ${notDeleted.length} not deleted`);
  emitStatus(context, `Deleting ${toDelete.length} items (${notDeleted.length} not deleted)...`, "info", "delete", "batch");

  const checkTime = new Date();
  for (const result of notDeleted) {
    const { task } = result;
    task.startTime = checkTime;
    task.endTime = checkTime;
    setTaskGraphError(task, result);
    if (result.skipped) {
      markTaskSkipped(task, result.skipKind, result.error);
      context.onTaskComplete?.(task);
    } else {
      task.status = "failed";
      if (result.error !== undefined) {
        task.error = result.error;
      } else {
        delete task.error;
      }
      context.onTaskError?.(task, new Error(result.error));
    }
    results.push(result);
  }

  for (let i = 0; i < toDelete.length; i += parallelRequests) {
    if (context.shouldCancel?.()) {
      console.log(`[FastDelete] Execution cancelled`);
      markPreparedTasksCancelled(toDelete.slice(i), results, context);
      break;
    }

    const pauseResult = await waitWhilePaused(context);
    if (pauseResult === "cancelled") {
      console.log(`[FastDelete] Execution cancelled while paused`);
      markPreparedTasksCancelled(toDelete.slice(i), results, context);
      break;
    }

    const batch = toDelete.slice(i, i + parallelRequests);
    const batchNum = Math.floor(i / parallelRequests) + 1;
    const totalBatches = Math.ceil(toDelete.length / parallelRequests);

    console.log(`[FastDelete] Processing batch ${batchNum}/${totalBatches} (${batch.length} items)`);

    const batchResults = await Promise.all(
      batch.map(async ({ task, target }): Promise<ExecutionResult> => {
        task.status = "running";
        task.startTime = new Date();
        context.onTaskStart?.(task);

        const outcome = context.isPreview
          ? ({ status: "deleted" } as const)
          : await sendDeleteRequest(task, target, context);

        switch (outcome.status) {
          case "deleted":
            task.status = "success";
            task.endTime = new Date();
            context.onTaskComplete?.(task);
            return { task, success: true, skipped: false };
          case "cancelled":
            markTaskSkipped(task, "cancelled", "Cancelled");
            task.endTime = new Date();
            context.onTaskComplete?.(task);
            return { task, success: false, skipped: true, skipKind: "cancelled", error: "Cancelled" };
          case "inUse": {
            const errorInfo = getGraphErrorInfo(outcome.error);
            markTaskSkipped(task, "blocked", outcome.reason);
            setTaskGraphError(task, errorInfo);
            task.endTime = new Date();
            context.onTaskComplete?.(task);
            return { task, success: false, skipped: true, skipKind: "blocked", error: outcome.reason, ...errorInfo };
          }
          case "failed": {
            const errorInfo = getGraphErrorInfo(outcome.error);
            task.status = "failed";
            task.error = outcome.error.message;
            setTaskGraphError(task, errorInfo);
            task.endTime = new Date();
            context.onTaskError?.(task, outcome.error);
            return { task, success: false, skipped: false, error: outcome.error.message, ...errorInfo };
          }
        }
      })
    );

    results.push(...batchResults);

    const hadThrottling = batchResults.some(
      (r) => Boolean(r.error && /\[429\]|TooManyRequests/.test(r.error))
    );

    context.onBatchProgress?.({
      isActive: true,
      currentBatch: batchNum,
      totalBatches,
      itemsInBatch: batch.length,
      apiVersion: "beta",
    });

    if (!context.isPreview && i + parallelRequests < toDelete.length) {
      const batchDelay = hadThrottling ? 5000 : delayBetweenBatches;
      if (hadThrottling) {
        console.log(`[FastDelete] Throttling detected - cooling down for ${batchDelay}ms before next batch`);
      }
      const waitResult = await sleepWithExecutionControl(batchDelay, context);
      if (waitResult === "cancelled") {
        console.log(`[FastDelete] Execution cancelled during inter-batch delay`);
        markPreparedTasksCancelled(toDelete.slice(i + parallelRequests), results, context);
        break;
      }
    }
  }

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.filter((r) => !r.success && !r.skipped).length;
  const skipCount = results.filter((r) => r.skipped).length;

  console.log(`[FastDelete] Complete: ${successCount} deleted, ${failCount} failed, ${skipCount} skipped`);
  emitStatus(
    context,
    `Deletion complete: ${successCount} deleted, ${failCount} failed, ${skipCount} skipped`,
    failCount > 0 ? "warning" : "success",
    "delete",
    "batch"
  );

  return results;
}
