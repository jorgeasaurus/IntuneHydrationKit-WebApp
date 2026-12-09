import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../setup/msw-handlers";

vi.mock("@/lib/auth/authUtils", () => ({
  assertActiveAccountMatches: vi.fn(),
  getAccessToken: vi.fn().mockResolvedValue("mock-access-token"),
}));

import { GraphClient } from "@/lib/graph/client";
import { AGENT_LICENSE_SKIP_REASON } from "@/lib/hydration/conditionalAccessBatch";
import { executeTasks } from "@/lib/hydration/engine";
import { deriveExecutionOutcome } from "@/lib/hydration/executionOutcome";
import { createSummary, generateJSONReport } from "@/lib/hydration/reporter";
import type { ExecutionContext } from "@/lib/hydration/types";
import { cacheTemplates, clearCategoryCache } from "@/lib/templates/loader";
import type { HydrationTask, TaskCategory } from "@/types/hydration";

// GraphClient and the engine run for real. Only the HTTP responses of Graph are fixed.
const GRAPH_BASE = "https://graph.microsoft.com";
const GROUPS = ["[IHD] Windows Devices", "[IHD] macOS Devices", "[IHD] iOS Devices"];
const FILTER = "[IHD] Corporate Windows";
const AGENT_POLICY = "[IHD] Block all agent identities from accessing resources";
const AGENT_LICENSE_ERROR = {
  error: {
    code: "BadRequest",
    message:
      "1267: Cannot create or update Conditional Access policies that target agents. This capability requires a Microsoft Agent 365 or Microsoft 365 E7 license.",
    innerError: { date: "2026-12-07T10:00:00", "request-id": "request-id", "client-request-id": "client-request-id" },
  },
};

function task(category: TaskCategory, itemName: string, index = 0): HydrationTask {
  return { id: `${category}-${index}`, category, operation: "create", itemName, status: "pending" };
}

function context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: new GraphClient(),
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedIntuneGroups: [],
    cachedFilters: [],
    cachedConditionalAccessPolicies: [],
    ...overrides,
  };
}

/** Answer every request in a $batch call with the response of its position. */
function answerBatch(responses: Array<{ status: number; body: unknown }>) {
  return http.post(`${GRAPH_BASE}/:version/$batch`, async ({ request }) => {
    const { requests } = (await request.json()) as { requests: Array<{ id: string }> };
    return HttpResponse.json({
      responses: requests.map(({ id }, index) => ({ id, ...responses[index] })),
    });
  });
}

function reportTasks(tasks: HydrationTask[]): Array<Record<string, unknown>> {
  const start = new Date("2026-12-07T10:00:00.000Z");
  const summary = createSummary("tenant-id", "create", start, new Date(start.getTime() + 1000), tasks);
  const outcome = deriveExecutionOutcome(tasks);
  if (outcome === "failed") throw new Error("A finished run has a reportable outcome.");
  const report = JSON.parse(generateJSONReport(summary, tasks, outcome, false));
  expect(report.metadata.reportVersion).toBe("2.0");
  return report.tasks;
}

describe("Graph status and error code on task results", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    cacheTemplates(
      "groups",
      GROUPS.map((displayName) => ({ displayName, description: "d", membershipRule: '(device.deviceOSType -eq "Windows")' })),
    );
    cacheTemplates("filters", [
      { displayName: FILTER, description: "d", platform: "windows10AndLater", rule: '(device.osVersion -startsWith "10")' },
    ]);
    cacheTemplates("conditionalAccess", [
      {
        displayName: AGENT_POLICY,
        state: "disabled",
        conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] } },
        grantControls: { operator: "OR", builtInControls: ["block"] },
      },
    ]);
  });

  afterEach(() => {
    for (const category of ["groups", "filters", "conditionalAccess"]) clearCategoryCache(category);
    vi.restoreAllMocks();
  });

  it("keeps the status and the code of each failed request in a batch, and puts them in the JSON report", async () => {
    server.use(
      answerBatch([
        { status: 201, body: { id: "group-created", displayName: GROUPS[0] } },
        { status: 400, body: { error: { code: "BadRequest", message: "Invalid membership rule" } } },
        { status: 403, body: { error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } } },
      ]),
    );
    const tasks = GROUPS.map((name, index) => ({ ...task("groups", name, index), templatePath: `Groups/group-${index}.json` }));

    await executeTasks(tasks, context());

    expect(tasks.map((item) => item.status)).toEqual(["success", "failed", "failed"]);
    expect(tasks[0].errorStatus).toBeUndefined();
    expect(tasks[0].errorCode).toBeUndefined();
    expect(tasks[1]).toMatchObject({ error: "Invalid membership rule", errorStatus: 400, errorCode: "BadRequest" });
    expect(tasks[2]).toMatchObject({ errorStatus: 403, errorCode: "Authorization_RequestDenied" });

    const [created, invalid, denied] = reportTasks(tasks);
    expect(created).toMatchObject({ templatePath: "Groups/group-0.json", createdObject: { id: "group-created" } });
    expect(created).not.toHaveProperty("errorStatus");
    expect(created).not.toHaveProperty("errorCode");
    expect(created).not.toHaveProperty("skipKind");
    expect(invalid).toMatchObject({
      templatePath: "Groups/group-1.json",
      status: "failed",
      error: "Invalid membership rule",
      errorStatus: 400,
      errorCode: "BadRequest",
    });
    expect(invalid).not.toHaveProperty("createdObject");
    expect(denied).toMatchObject({ errorStatus: 403, errorCode: "Authorization_RequestDenied" });
  });

  it("keeps the status and the code of a failed sequential create", async () => {
    server.use(
      http.post(`${GRAPH_BASE}/beta/deviceManagement/assignmentFilters`, () =>
        HttpResponse.json({ error: { code: "Forbidden", message: "Application is not authorized" } }, { status: 403 }),
      ),
    );
    const filterTask = task("filters", FILTER);

    // stopOnFirstError turns batching off, so the task goes through the sequential executor.
    await executeTasks([filterTask], context({ stopOnFirstError: true }));

    expect(filterTask).toMatchObject({ status: "failed", errorStatus: 403, errorCode: "Forbidden" });
    expect(reportTasks([filterTask])[0]).toMatchObject({ status: "failed", errorStatus: 403, errorCode: "Forbidden" });
  });

  it.each([
    ["batch", false],
    ["sequential", true],
  ])("reports a policy that Graph refuses for the agent license as blocked, with the status and the code (%s path)", async (_path, stopOnFirstError) => {
    server.use(
      answerBatch([{ status: 400, body: AGENT_LICENSE_ERROR }]),
      http.post(`${GRAPH_BASE}/:version/identity/conditionalAccess/policies`, () =>
        HttpResponse.json(AGENT_LICENSE_ERROR, { status: 400 }),
      ),
    );
    const policyTask = task("conditionalAccess", AGENT_POLICY);

    await executeTasks([policyTask], context({ stopOnFirstError }));

    expect(policyTask).toMatchObject({
      status: "skipped",
      skipKind: "blocked",
      error: AGENT_LICENSE_SKIP_REASON,
      errorStatus: 400,
      errorCode: "BadRequest",
    });
    expect(reportTasks([policyTask])[0]).toMatchObject({
      status: "skipped",
      skipKind: "blocked",
      reason: AGENT_LICENSE_SKIP_REASON,
      errorStatus: 400,
      errorCode: "BadRequest",
    });
  });
});
