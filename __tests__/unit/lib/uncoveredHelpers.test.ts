import { afterEach, describe, expect, it, vi } from "vitest";

import { getRunModeLabel, getRunOutcomeLabel } from "@/lib/history/runHistoryFormat";
import { readExecutionRecord } from "@/lib/hydration/executionRecord";
import {
  beginExecution,
  finishExecution,
  forceResetExecutionSessionForTests,
  getExecutionState,
} from "@/lib/hydration/executionStateStore";
import { resetHydrationFlow } from "@/lib/hydration/resetHydrationFlow";
import { createRunProvenance } from "@/lib/hydration/runProvenance";
import { markTaskSkipped } from "@/lib/hydration/taskTransitions";
import { EXECUTION_RECORD_STORAGE_KEY } from "@/lib/storageKeys";
import { PINNABLE_VERSION_PATTERN } from "@/lib/winget/versionText";
import packageInfo from "@/package.json";
import manifest from "@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json";
import type { HydrationTask } from "@/types/hydration";

function makePendingTask(): HydrationTask {
  return {
    id: "task-1",
    category: "groups",
    operation: "create",
    itemName: "[IHD] Test Group",
    status: "pending",
  };
}

afterEach(() => {
  forceResetExecutionSessionForTests();
});

describe("lib/history/runHistoryFormat", () => {
  it("formats live and preview create/delete mode labels", () => {
    expect(getRunModeLabel({ operationMode: "create", isPreview: false })).toBe("Create");
    expect(getRunModeLabel({ operationMode: "delete", isPreview: false })).toBe("Delete");
    expect(getRunModeLabel({ operationMode: "create", isPreview: true })).toBe("Preview (create)");
    expect(getRunModeLabel({ operationMode: "delete", isPreview: true })).toBe("Preview (delete)");
  });

  it("formats every execution outcome label", () => {
    expect(getRunOutcomeLabel("succeeded")).toBe("Succeeded");
    expect(getRunOutcomeLabel("completedWithIssues")).toBe("Completed with issues");
    expect(getRunOutcomeLabel("cancelled")).toBe("Cancelled");
    expect(getRunOutcomeLabel("failed")).toBe("Run failed");
  });
});

describe("lib/hydration/resetHydrationFlow", () => {
  it("clears the execution record, resets the execution session, and resets wizard state", () => {
    const store = new Map<string, string>([
      [EXECUTION_RECORD_STORAGE_KEY, JSON.stringify({ stale: true })],
    ]);
    const storage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    const runId = beginExecution({
      operationMode: "create",
      isPreview: false,
      selectedObjectCount: 1,
      tenantId: "tenant-1",
      homeAccountId: "account-1",
      tenantName: "Contoso",
    });
    expect(runId).not.toBeNull();
    finishExecution(runId!, {
      endTime: new Date("2026-01-01T00:01:00.000Z"),
      summary: null,
      outcome: "succeeded",
      fatalError: null,
    });
    expect(getExecutionState().phase).toBe("completed");

    const resetWizard = vi.fn();
    resetHydrationFlow(storage, resetWizard);

    expect(store.has(EXECUTION_RECORD_STORAGE_KEY)).toBe(false);
    expect(readExecutionRecord(storage)).toBeNull();
    expect(getExecutionState().phase).toBe("idle");
    expect(resetWizard).toHaveBeenCalledTimes(1);
  });
});

describe("lib/hydration/runProvenance", () => {
  it("captures unique runId, appVersion, and bundled OIB manifest metadata", () => {
    const first = createRunProvenance();
    const second = createRunProvenance();

    expect(first.runId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second.runId).not.toBe(first.runId);
    expect(first.appVersion).toBe(packageInfo.version);
    expect(first.baselineVersion).toBe(manifest.windowsVersion);
    expect(first.baselineSourceSha).toBe(manifest.sourceSha);
  });
});

describe("lib/hydration/taskTransitions", () => {
  it("marks a task as skipped with skipKind and optional error", () => {
    const task = makePendingTask();

    markTaskSkipped(task, "blocked", "Requires license");

    expect(task.status).toBe("skipped");
    expect(task.skipKind).toBe("blocked");
    expect(task.error).toBe("Requires license");

    markTaskSkipped(task, "noOp");
    expect(task.skipKind).toBe("noOp");
    expect(task.error).toBeUndefined();
  });
});

describe("lib/winget/versionText", () => {
  it("accepts safe WinGet version strings", () => {
    for (const version of ["1.0", "24.09", "8.9.9.1", "1.2.3-rc.1+build.42", "2026_04_01", "v2.0"]) {
      expect(PINNABLE_VERSION_PATTERN.test(version), version).toBe(true);
    }
  });

  it("rejects empty, overlong, or shell-unsafe version strings", () => {
    for (const bad of ["", "-1.0", ".1.0", "1.0 --force", "1.0'", "1.0;calc", "1.0$(whoami)", "1." + "0".repeat(64)]) {
      expect(PINNABLE_VERSION_PATTERN.test(bad), bad).toBe(false);
    }
  });
});
