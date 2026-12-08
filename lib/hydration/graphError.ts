import type { HydrationTask } from "@/types/hydration";

export type GraphErrorInfo = Pick<HydrationTask, "errorStatus" | "errorCode">;

/**
 * Read the HTTP status and the Graph error code from an error that GraphClient threw or
 * from a failed batch response. Both carry them as `status` and `code`. Values that are
 * not there are left out.
 */
export function getGraphErrorInfo(error: unknown): GraphErrorInfo {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return {
    ...(typeof status === "number" ? { errorStatus: status } : {}),
    ...(typeof code === "string" && code ? { errorCode: code } : {}),
  };
}

/** Put the Graph error details of a result on its task. */
export function setTaskGraphError(task: HydrationTask, info: GraphErrorInfo): void {
  if (info.errorStatus !== undefined) task.errorStatus = info.errorStatus;
  if (info.errorCode !== undefined) task.errorCode = info.errorCode;
}
