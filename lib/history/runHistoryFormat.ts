import type { RunHistoryEntry } from "@/lib/history/runHistory";

/** Mode label for a run: create, delete, or a preview of one of them. */
export function getRunModeLabel(entry: Pick<RunHistoryEntry, "operationMode" | "isPreview">): string {
  const operation = entry.operationMode === "delete" ? "Delete" : "Create";
  return entry.isPreview ? `Preview (${operation.toLowerCase()})` : operation;
}

const OUTCOME_LABELS: Record<RunHistoryEntry["outcome"], string> = {
  succeeded: "Succeeded",
  completedWithIssues: "Completed with issues",
  cancelled: "Cancelled",
  failed: "Run failed",
};

export function getRunOutcomeLabel(outcome: RunHistoryEntry["outcome"]): string {
  return OUTCOME_LABELS[outcome];
}
