import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addRunHistoryEntry, createRunHistoryEntry, readRunHistory } from "@/lib/history/runHistory";
import { deriveExecutionOutcome } from "@/lib/hydration/executionOutcome";
import { readExecutionRecord, writeExecutionRecord, type ExecutionRecord } from "@/lib/hydration/executionRecord";
import { createSummary, generateCSVReport, generateJSONReport, generateMarkdownReport } from "@/lib/hydration/reporter";
import { EXECUTION_RECORD_STORAGE_KEY, RUN_HISTORY_STORAGE_KEY } from "@/lib/storageKeys";
import type { HydrationTask } from "@/types/hydration";
import { buildEntry, OWNER_A } from "../../helpers/runHistoryFixtures";

const START = new Date("2026-12-07T10:00:00.000Z");
const END = new Date("2026-12-07T10:00:04.000Z");

/** One task per result kind: created, failed and blocked by Graph, and an existing object. */
function runTasks(): HydrationTask[] {
  const times = { startTime: START, endTime: END };
  return [
    {
      id: "task-1", category: "baseline", operation: "create", itemName: "[IHD] Win - OIB - SC - Defender",
      templatePath: "OpenIntuneBaseline/WINDOWS/SettingsCatalog/Win - OIB - SC - Defender.json",
      status: "success", createdObject: { id: "policy-id", policyType: "SettingsCatalog" }, ...times,
    },
    {
      id: "task-2", category: "groups", operation: "create", itemName: "[IHD] Intune - Windows Devices",
      status: "failed", error: "Invalid membership rule", errorStatus: 400, errorCode: "BadRequest", ...times,
    },
    {
      id: "task-3", category: "conditionalAccess", operation: "create", itemName: "[IHD] Block agents",
      status: "skipped", skipKind: "blocked", error: "Requires a Microsoft Agent 365 or Microsoft 365 E7 license",
      errorStatus: 400, errorCode: "BadRequest", ...times,
    },
    {
      id: "task-4", category: "filters", operation: "create", itemName: "[IHD] Windows - Corporate",
      status: "skipped", skipKind: "noOp", error: "Already exists", ...times,
    },
  ];
}

function withoutGraphErrors(tasks: HydrationTask[]): HydrationTask[] {
  return tasks.map((task) => {
    const copy = { ...task };
    delete copy.errorStatus;
    delete copy.errorCode;
    return copy;
  });
}

function createRecord(tasks: HydrationTask[]): ExecutionRecord {
  const outcome = deriveExecutionOutcome(tasks);
  if (outcome === "failed") throw new Error("A finished run has a reportable outcome.");
  return {
    tenantId: "tenant-1",
    homeAccountId: "home-tenant-1",
    operationMode: "create",
    isPreview: false,
    selectedObjectCount: tasks.length,
    outcome,
    fatalError: null,
    startTime: START,
    endTime: END,
    tasks,
    activityLog: [],
    summary: createSummary("tenant-1", "create", START, END, tasks),
  };
}

describe("JSON report", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: END, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds the Graph status and code, the template path, the skip kind and the created object to each task", () => {
    const tasks = runTasks();
    const report = JSON.parse(generateJSONReport(createSummary("tenant-1", "create", START, END, tasks), tasks, "completedWithIssues", false));

    expect(report.metadata.reportVersion).toBe("2.0");
    const [created, failed, blocked, existing] = report.tasks;
    expect(created).toMatchObject({
      templatePath: "OpenIntuneBaseline/WINDOWS/SettingsCatalog/Win - OIB - SC - Defender.json",
      createdObject: { id: "policy-id", policyType: "SettingsCatalog" },
    });
    for (const key of ["errorStatus", "errorCode", "skipKind"]) expect(created).not.toHaveProperty(key);
    expect(failed).toMatchObject({ status: "failed", error: "Invalid membership rule", errorStatus: 400, errorCode: "BadRequest" });
    expect(failed).not.toHaveProperty("skipKind");
    expect(blocked).toMatchObject({ status: "skipped", skipKind: "blocked", errorStatus: 400, errorCode: "BadRequest" });
    expect(existing).toMatchObject({ status: "skipped", skipKind: "noOp", reason: "Already exists" });
    expect(existing).not.toHaveProperty("errorStatus");
  });

  it("keeps the markdown and CSV reports without the Graph status and code", () => {
    const tasks = runTasks();
    const plain = withoutGraphErrors(tasks);
    const summary = createSummary("tenant-1", "create", START, END, tasks);

    expect(generateMarkdownReport(summary, tasks, "completedWithIssues", false)).toBe(
      generateMarkdownReport(summary, plain, "completedWithIssues", false),
    );
    expect(generateCSVReport(tasks, "completedWithIssues", false, summary)).toBe(
      generateCSVReport(plain, "completedWithIssues", false, summary),
    );
  });
});

describe("execution record", () => {
  beforeEach(() => sessionStorage.clear());

  it("stores and restores the Graph status and code of the tasks", () => {
    const record = createRecord(runTasks());

    writeExecutionRecord(sessionStorage, record);

    expect(readExecutionRecord(sessionStorage)).toEqual(record);
    expect(readExecutionRecord(sessionStorage)?.tasks[1]).toMatchObject({ errorStatus: 400, errorCode: "BadRequest" });
  });

  it("loads a record saved before the Graph status and code existed", () => {
    const older = createRecord(withoutGraphErrors(runTasks()));
    sessionStorage.setItem(EXECUTION_RECORD_STORAGE_KEY, JSON.stringify(older));

    const record = readExecutionRecord(sessionStorage);

    expect(record).not.toBeNull();
    expect(record?.tasks[1]).toMatchObject({ status: "failed", error: "Invalid membership rule" });
    expect(record?.tasks[1].errorStatus).toBeUndefined();
  });
});

describe("run history", () => {
  beforeEach(() => sessionStorage.clear());

  it("keeps the Graph status and code of the tasks", () => {
    const tasks = runTasks();
    addRunHistoryEntry(
      sessionStorage,
      createRunHistoryEntry({
        configuration: { ...OWNER_A, operationMode: "create", isPreview: false, selectedObjectCount: tasks.length },
        tasks,
        summary: createSummary(OWNER_A.tenantId, "create", START, END, tasks),
        outcome: deriveExecutionOutcome(tasks),
        fatalError: null,
        startTime: START,
        endTime: END,
        pausedMs: 0,
      }),
    );

    const [stored] = readRunHistory(sessionStorage, OWNER_A);

    expect(stored.tasks[1]).toMatchObject({ errorStatus: 400, errorCode: "BadRequest" });
    expect(stored.tasks[2]).toMatchObject({ skipKind: "blocked", errorStatus: 400, errorCode: "BadRequest" });
  });

  it("reads an entry saved before the Graph status and code existed", () => {
    const older = buildEntry(OWNER_A, 2);
    expect(older.tasks.some((task) => task.status === "failed")).toBe(true);
    sessionStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify({ version: 1, entries: [older] }));

    const [stored] = readRunHistory(sessionStorage, OWNER_A);

    expect(stored.id).toBe(older.id);
    expect(stored.tasks).toHaveLength(2);
    expect(stored.tasks.every((task) => task.errorStatus === undefined && task.errorCode === undefined)).toBe(true);
  });
});
