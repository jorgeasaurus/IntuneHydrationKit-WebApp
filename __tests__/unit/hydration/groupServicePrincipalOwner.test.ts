import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../setup/msw-handlers";

vi.mock("@/lib/auth/authUtils", () => ({
  assertActiveAccountMatches: vi.fn(),
  getAccessToken: vi.fn().mockResolvedValue("mock-access-token"),
}));

import { GraphClient } from "@/lib/graph/client";
import { executeTasks } from "@/lib/hydration/engine";
import { deriveExecutionOutcome } from "@/lib/hydration/executionOutcome";
import { createSummary, generateJSONReport } from "@/lib/hydration/reporter";
import { executeGroupTask } from "@/lib/hydration/taskExecutors/groupTask";
import type { ExecutionContext } from "@/lib/hydration/types";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchDynamicGroups,
  fetchStaticGroups,
} from "@/lib/templates/loader";
import { getSmokeOutcome } from "@/scripts/smoke/results";
import type { HydrationTask } from "@/types/hydration";
import { serveTemplateFiles } from "../../helpers/templateFiles";

// GraphClient and the engine run for real. Only the HTTP responses of Graph are fixed.
const GRAPH_BASE = "https://graph.microsoft.com";
const APP_ID = "f1346770-5b25-470b-88bd-d5744ab7952c";
const SP_ID = "3a6f2fe6-8352-4136-a476-fb4000b5c0c8";
const OWNER_URL = `${GRAPH_BASE}/v1.0/servicePrincipals/${SP_ID}`;
const OWNER_BIND = "owners@odata.bind";
const PREPARATION = "[IHD] Windows Autopilot device preparation";
const PILOT = "[IHD] Intune - Assignment Ring Pilot Users";

const EXISTING_GROUP = {
  "@odata.type": "#microsoft.graph.group" as const,
  id: "existing-group",
  displayName: PREPARATION,
  description: "d Imported by Intune Hydration Kit",
  groupTypes: [],
  mailEnabled: false,
  mailNickname: "x",
  securityEnabled: true,
};

type Json = Record<string, unknown>;
interface Sent {
  method: string;
  /** Path and query after the host, decoded. */
  url: string;
  body?: Json;
}

function task(itemName: string, operation: "create" | "delete" = "create"): HydrationTask {
  return { id: itemName, category: "groups", operation, itemName, status: "pending" };
}

function context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: new GraphClient(),
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedIntuneGroups: [],
    ...overrides,
  };
}

function graphError(status: number, message: string, code = "Request_Failed") {
  return HttpResponse.json({ error: { code, message } }, { status });
}

/**
 * A tenant that records every request. `servicePrincipals` answers the lookup, `createGroup` each
 * direct POST /groups in turn, and `addOwner` each POST .../owners/$ref in turn (the last entry repeats).
 */
function serveTenant(options: {
  servicePrincipals?: () => Response;
  createServicePrincipal?: () => Response;
  createGroup?: Array<(body: Json) => Response>;
  addOwner?: Array<() => Response>;
  /** Groups that GET /groups lists, for the lookup after a create whose response was lost. */
  groups?: Json[];
  groupByIdDescription?: string;
  owners?: () => Response;
} = {}): Sent[] {
  const sent: Sent[] = [];
  const next = <T,>(queue: T[] | undefined, used: number): T | undefined => queue?.[Math.min(used, queue.length - 1)];
  let nextId = 1;
  let groupPosts = 0;
  let ownerPosts = 0;
  const record = async (request: Request): Promise<Json | undefined> => {
    const url = new URL(request.url);
    const body = request.method === "GET" ? undefined : ((await request.json().catch(() => undefined)) as Json | undefined);
    sent.push({ method: request.method, url: decodeURIComponent(url.pathname + url.search), body });
    return body;
  };
  server.use(
    http.post(`${GRAPH_BASE}/:version/$batch`, async ({ request }) => {
      const body = (await record(request)) as { requests: Array<{ id: string }> };
      return HttpResponse.json({
        responses: body.requests.map(({ id }) => ({ id, status: 201, body: { id: `batch-group-${nextId++}` } })),
      });
    }),
    http.get(`${GRAPH_BASE}/v1.0/servicePrincipals`, async ({ request }) => {
      await record(request);
      return options.servicePrincipals?.() ?? HttpResponse.json({ value: [{ id: SP_ID }] });
    }),
    http.post(`${GRAPH_BASE}/v1.0/servicePrincipals`, async ({ request }) => {
      await record(request);
      return options.createServicePrincipal?.() ?? HttpResponse.json({ id: SP_ID }, { status: 201 });
    }),
    http.post(`${GRAPH_BASE}/:version/groups`, async ({ request }) => {
      const body = (await record(request)) ?? {};
      const answer = next(options.createGroup, groupPosts++);
      return answer ? answer(body) : HttpResponse.json({ ...body, id: `group-${nextId++}` }, { status: 201 });
    }),
    http.get(`${GRAPH_BASE}/:version/groups`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ value: options.groups ?? [] });
    }),
    http.get(`${GRAPH_BASE}/:version/groups/:id/owners`, async ({ request, params }) => {
      await record(request);
      // Graph v1.0 does not list service principals as owners.
      if (params.version !== "beta") return HttpResponse.json({ value: [] });
      return options.owners?.() ?? HttpResponse.json({ value: [] });
    }),
    http.post(`${GRAPH_BASE}/v1.0/groups/:id/owners/$ref`, async ({ request }) => {
      await record(request);
      return next(options.addOwner, ownerPosts++)?.() ?? new HttpResponse(null, { status: 204 });
    }),
    http.get(`${GRAPH_BASE}/v1.0/groups/:id`, async ({ request, params }) => {
      await record(request);
      return HttpResponse.json({
        id: params.id,
        displayName: PREPARATION,
        description: options.groupByIdDescription ?? "d Imported by Intune Hydration Kit",
      });
    }),
    http.delete(`${GRAPH_BASE}/:version/groups/:id`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.all(`${GRAPH_BASE}/*`, async ({ request }) => {
      await record(request);
      return graphError(501, "The test tenant does not serve this request");
    }),
  );
  return sent;
}

const created = (id: string) => (body: Json) => HttpResponse.json({ ...body, id }, { status: 201 });
const refused = (status: number) => () => graphError(status, `Refused with ${status}`);

/** Run tasks with fake timers, so the waits of the engine and of the retries take no time. */
async function execute(tasks: HydrationTask[], runContext: ExecutionContext): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let outcome: { error: unknown } | undefined;
    executeTasks(tasks, runContext).then(
      () => (outcome = { error: undefined }),
      (error: unknown) => (outcome = { error }),
    );
    while (!outcome) await vi.advanceTimersByTimeAsync(1000);
    if (outcome.error) throw outcome.error;
  } finally {
    vi.useRealTimers();
  }
}

const groupCreates = (sent: Sent[]) => sent.filter((request) => request.method === "POST" && /^\/(v1\.0|beta)\/groups$/.test(request.url));
const ownerAdds = (sent: Sent[]) => sent.filter((request) => request.url.endsWith("/owners/$ref"));
const servicePrincipalRequests = (sent: Sent[]) => sent.filter((request) => request.url.includes("/servicePrincipals"));
const batchedBodies = (sent: Sent[]) =>
  sent
    .filter((request) => request.url.endsWith("/$batch"))
    .flatMap((request) => (request.body as { requests: Array<{ body: Json }> }).requests.map((entry) => entry.body));

function reportOf(tasks: HydrationTask[]): { summary: { warnings: Array<{ task: string; message: string }> }; tasks: Json[] } {
  const start = new Date("2026-12-08T10:00:00.000Z");
  const summary = createSummary("tenant-id", "create", start, new Date(start.getTime() + 1000), tasks);
  const outcome = deriveExecutionOutcome(tasks);
  if (outcome === "failed") throw new Error("A finished run has a reportable outcome.");
  return JSON.parse(generateJSONReport(summary, tasks, outcome, false));
}

describe("group that needs the Intune Provisioning Client service principal as an owner", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    cacheTemplates("groups", [
      { displayName: PILOT, description: "d", isStaticGroup: true },
      { displayName: PREPARATION, description: "d", isStaticGroup: true, requiresServicePrincipalOwner: true },
      { displayName: `${PREPARATION} 2`, description: "d", isStaticGroup: true, requiresServicePrincipalOwner: true },
      { displayName: `${PREPARATION} 3`, description: "d", isStaticGroup: true, requiresServicePrincipalOwner: true },
    ]);
  });

  afterEach(() => {
    clearCategoryCache("groups");
    vi.restoreAllMocks();
  });

  it("sets the owner in the create request of the flagged group only", async () => {
    const sent = serveTenant();
    const tasks = [task(PILOT), task(PREPARATION)];

    await execute(tasks, context());

    // The other group stays in the $batch request, with the same body as before.
    expect(batchedBodies(sent)).toEqual([
      {
        "@odata.type": "#microsoft.graph.group",
        displayName: PILOT,
        description: "d - Imported by Intune Hydration Kit",
        groupTypes: [],
        mailEnabled: false,
        mailNickname: "IHDIntuneAssignmentRingPilotUsers",
        securityEnabled: true,
      },
    ]);
    expect(servicePrincipalRequests(sent)).toEqual([
      { method: "GET", url: `/v1.0/servicePrincipals?$filter=appId eq '${APP_ID}'&$select=id`, body: undefined },
    ]);
    expect(groupCreates(sent)).toEqual([
      {
        method: "POST",
        url: "/v1.0/groups",
        body: {
          "@odata.type": "#microsoft.graph.group",
          displayName: PREPARATION,
          description: "d - Imported by Intune Hydration Kit",
          groupTypes: [],
          mailEnabled: false,
          mailNickname: "IHDWindowsAutopilotdevicepreparation",
          securityEnabled: true,
          [OWNER_BIND]: [OWNER_URL],
        },
      },
    ]);
    expect(ownerAdds(sent)).toEqual([]);
    expect(tasks.map((item) => item.status)).toEqual(["success", "success"]);
    expect(tasks[1].createdObject?.id).toBe("group-2");
    expect(tasks[1].warning).toBeUndefined();
    expect(deriveExecutionOutcome(tasks)).toBe("succeeded");
  });

  it("reads the service principal one time for a run with several flagged groups", async () => {
    const sent = serveTenant();
    const tasks = [task(PREPARATION), task(`${PREPARATION} 2`), task(`${PREPARATION} 3`)];

    await execute(tasks, context());

    expect(servicePrincipalRequests(sent)).toHaveLength(1);
    expect(groupCreates(sent).map((request) => request.body?.[OWNER_BIND])).toEqual([[OWNER_URL], [OWNER_URL], [OWNER_URL]]);
    expect(tasks.map((item) => item.status)).toEqual(["success", "success", "success"]);
  });

  it("creates the service principal when the tenant does not have it", async () => {
    const sent = serveTenant({
      servicePrincipals: () => HttpResponse.json({ value: [] }),
      createServicePrincipal: () => HttpResponse.json({ id: "new-sp-id", appId: APP_ID }, { status: 201 }),
    });
    const tasks = [task(PREPARATION), task(`${PREPARATION} 2`)];

    await execute(tasks, context());

    expect(servicePrincipalRequests(sent).map(({ method, body }) => ({ method, body }))).toEqual([
      { method: "GET", body: undefined },
      { method: "POST", body: { appId: APP_ID } },
    ]);
    const bind = [`${GRAPH_BASE}/v1.0/servicePrincipals/new-sp-id`];
    expect(groupCreates(sent).map((request) => request.body?.[OWNER_BIND])).toEqual([bind, bind]);
    expect(tasks.map((item) => item.warning)).toEqual([undefined, undefined]);
  });

  it.each([
    ["the lookup is refused", { servicePrincipals: refused(403) }, 1],
    // The lookup is sent again after the failed create: GET, POST, GET.
    ["the service principal is missing and its creation is refused", { servicePrincipals: () => HttpResponse.json({ value: [] }), createServicePrincipal: refused(403) }, 3],
  ])("creates the groups without an owner and with a warning when %s", async (_name, tenant, expectedRequests) => {
    const sent = serveTenant(tenant);
    const tasks = [task(PREPARATION), task(`${PREPARATION} 2`)];

    await execute(tasks, context());

    // The failed result is kept for the run: the second group does not ask again.
    expect(servicePrincipalRequests(sent)).toHaveLength(expectedRequests);
    expect(groupCreates(sent)).toHaveLength(2);
    for (const request of groupCreates(sent)) expect(request.body).not.toHaveProperty(OWNER_BIND);
    expect(ownerAdds(sent)).toEqual([]);
    for (const item of tasks) {
      expect(item.status).toBe("success");
      expect(item.createdObject?.id).toMatch(/^group-/);
      expect(item.warning).toMatch(/^Created without the service principal owner\. .*Refused with 403/);
      expect(getSmokeOutcome(item, false)).toBe("created");
    }
    expect(reportOf(tasks).summary.warnings.map((warning) => warning.task)).toEqual([PREPARATION, `${PREPARATION} 2`]);
    expect(deriveExecutionOutcome(tasks)).toBe("completedWithIssues");
  });

  describe("service principal create that fails", () => {
    const LOOKUP = { method: "GET", url: `/v1.0/servicePrincipals?$filter=appId eq '${APP_ID}'&$select=id`, body: undefined };
    const CREATE = { method: "POST", url: "/v1.0/servicePrincipals", body: { appId: APP_ID } };
    /** The first lookup finds no service principal. Each later lookup finds it. */
    const foundOnSecondLookup = () => {
      let lookups = 0;
      return () => HttpResponse.json({ value: lookups++ === 0 ? [] : [{ id: SP_ID }] });
    };

    it.each([
      ["a 409 conflict", () => graphError(409, "Another object with the same value for property appId already exists.")],
      ["a 400 conflict", () => graphError(400, "The service principal already exists.")],
      ["a 500 error", () => graphError(500, "Internal error")],
      ["a response with no ID", () => HttpResponse.json({}, { status: 201 })],
    ])("reads the service principal again after %s and sets it as the owner", async (_name, createServicePrincipal) => {
      const sent = serveTenant({ servicePrincipals: foundOnSecondLookup(), createServicePrincipal });
      const tasks = [task(PREPARATION), task(`${PREPARATION} 2`)];

      await execute(tasks, context());

      // The found ID is kept for the run: the second group sends no service principal request.
      expect(servicePrincipalRequests(sent)).toEqual([LOOKUP, CREATE, LOOKUP]);
      expect(groupCreates(sent).map((request) => request.body?.[OWNER_BIND])).toEqual([[OWNER_URL], [OWNER_URL]]);
      expect(ownerAdds(sent)).toEqual([]);
      expect(tasks.map((item) => item.status)).toEqual(["success", "success"]);
      expect(tasks.map((item) => item.warning)).toEqual([undefined, undefined]);
    });

    it.each([
      ["a 500 error", () => graphError(500, "Internal error"), "Internal error"],
      ["a response with no ID", () => HttpResponse.json({}, { status: 201 }), "Graph returned no ID for the new service principal."],
    ])("creates the group without an owner and gives the create error when the second lookup after %s finds nothing", async (_name, createServicePrincipal, message) => {
      const sent = serveTenant({ servicePrincipals: () => HttpResponse.json({ value: [] }), createServicePrincipal });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(servicePrincipalRequests(sent)).toEqual([LOOKUP, CREATE, LOOKUP]);
      expect(groupCreates(sent)).toHaveLength(1);
      expect(groupCreates(sent)[0].body).not.toHaveProperty(OWNER_BIND);
      expect(tasks[0].status).toBe("success");
      expect(tasks[0].warning).toMatch(/^Created without the service principal owner\. /);
      expect(tasks[0].warning).toContain(message);
    });

    it("gives the create error when the second lookup also fails", async () => {
      let lookups = 0;
      const sent = serveTenant({
        servicePrincipals: () => (lookups++ === 0 ? HttpResponse.json({ value: [] }) : graphError(403, "Lookup refused")),
        createServicePrincipal: () => graphError(409, "The service principal already exists."),
      });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(servicePrincipalRequests(sent)).toEqual([LOOKUP, CREATE, LOOKUP]);
      expect(groupCreates(sent)[0].body).not.toHaveProperty(OWNER_BIND);
      expect(tasks[0].warning).toContain("The service principal already exists.");
      expect(tasks[0].warning).not.toContain("Lookup refused");
    });

    it("guard: stops a cancelled run during the create and does not read the service principal again", async () => {
      let cancelled = false;
      const sent = serveTenant({
        servicePrincipals: () => HttpResponse.json({ value: [] }),
        createServicePrincipal: () => {
          cancelled = true;
          return graphError(429, "Too many requests");
        },
      });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context({ shouldCancel: () => cancelled }));

      expect(servicePrincipalRequests(sent)).toEqual([LOOKUP, CREATE]);
      expect(groupCreates(sent)).toEqual([]);
      expect(tasks[0].status).not.toBe("success");
      expect(tasks[0].createdObject).toBeUndefined();
    });
  });

  describe.each([400, 403, 404])("create with owner refused with %i", (status) => {
    it("creates the group without the owner, then adds the owner and retries a 404", async () => {
      const sent = serveTenant({
        createGroup: [refused(status), created("fallback-group")],
        addOwner: [refused(404), refused(404), () => new HttpResponse(null, { status: 204 })],
      });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      const creates = groupCreates(sent);
      expect(creates).toHaveLength(2);
      expect(creates[0].body?.[OWNER_BIND]).toEqual([OWNER_URL]);
      expect(creates[1].body).not.toHaveProperty(OWNER_BIND);
      expect(creates[1].body).toEqual({ ...creates[0].body, [OWNER_BIND]: undefined });
      expect(ownerAdds(sent)).toEqual([
        { method: "POST", url: "/v1.0/groups/fallback-group/owners/$ref", body: { "@odata.id": OWNER_URL } },
        { method: "POST", url: "/v1.0/groups/fallback-group/owners/$ref", body: { "@odata.id": OWNER_URL } },
        { method: "POST", url: "/v1.0/groups/fallback-group/owners/$ref", body: { "@odata.id": OWNER_URL } },
      ]);
      expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "fallback-group" } });
      expect(tasks[0].warning).toBeUndefined();
    });

    it("reports the group as created with a warning when the owner add fails on every attempt", async () => {
      const sent = serveTenant({
        createGroup: [refused(status), created("fallback-group")],
        addOwner: [() => graphError(404, "Resource 'fallback-group' does not exist", "Request_ResourceNotFound")],
      });
      const tasks = [task(PREPARATION)];
      const runContext = context();

      await execute(tasks, runContext);

      expect(groupCreates(sent)).toHaveLength(2);
      // The first attempt and three retries.
      expect(ownerAdds(sent)).toHaveLength(4);
      expect(tasks[0]).toMatchObject({
        status: "success",
        createdObject: { id: "fallback-group" },
        warning: "Created, but the service principal owner was not added: [404] Resource 'fallback-group' does not exist",
      });
      expect(tasks[0].error).toBeUndefined();
      expect(getSmokeOutcome(tasks[0], false)).toBe("created");
      const report = reportOf(tasks);
      expect(report.summary.warnings).toEqual([expect.objectContaining({ task: PREPARATION, message: tasks[0].warning })]);
      expect(report.tasks[0]).toMatchObject({ status: "success", warning: tasks[0].warning, createdObject: { id: "fallback-group" } });
      expect(runContext.cachedIntuneGroups).toContainEqual(expect.objectContaining({ id: "fallback-group" }));
    });
  });

  it.each([429, 503])("retries the owner add after a %i response", async (status) => {
    const sent = serveTenant({
      createGroup: [refused(403), created("fallback-group")],
      addOwner: [refused(status), () => new HttpResponse(null, { status: 204 })],
    });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context());

    expect(ownerAdds(sent)).toHaveLength(2);
    expect(tasks[0].warning).toBeUndefined();
  });

  it("does not retry an owner add that Graph refuses with 403", async () => {
    const sent = serveTenant({ createGroup: [refused(404), created("fallback-group")], addOwner: [refused(403)] });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context());

    expect(ownerAdds(sent)).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: "success", warning: expect.stringContaining("was not added: [403] Refused with 403") });
  });

  it("takes a second owner add that Graph answers with 'already exist' as done", async () => {
    const sent = serveTenant({
      createGroup: [refused(400), created("fallback-group")],
      addOwner: [
        refused(503),
        () => graphError(400, "One or more added object references already exist for the following modified properties: 'owners'."),
      ],
    });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context());

    expect(ownerAdds(sent)).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "fallback-group" } });
    expect(tasks[0].warning).toBeUndefined();
  });

  it("keeps the group as created when the run is cancelled during an owner add retry", async () => {
    let cancelled = false;
    const sent = serveTenant({
      createGroup: [refused(403), created("fallback-group")],
      addOwner: [
        () => {
          cancelled = true;
          return graphError(404, "Not found yet");
        },
      ],
    });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context({ shouldCancel: () => cancelled }));

    expect(ownerAdds(sent)).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      status: "success",
      createdObject: { id: "fallback-group" },
      warning: "Created, but the service principal owner was not added: Cancelled by user",
    });
  });

  it("fails after a 500 on the create with owner and does not send a second create", async () => {
    const sent = serveTenant({ createGroup: [refused(500)] });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context());

    expect(groupCreates(sent)).toHaveLength(1);
    expect(groupCreates(sent)[0].body?.[OWNER_BIND]).toEqual([OWNER_URL]);
    expect(ownerAdds(sent)).toEqual([]);
    expect(tasks[0]).toMatchObject({ status: "failed", errorStatus: 500 });
    expect(tasks[0].createdObject).toBeUndefined();
    expect(getSmokeOutcome(tasks[0], false)).toBe("failed");
  });

  describe("create with owner whose response was lost (500) and that the lookup finds", () => {
    const RECOVERED = { id: "recovered-group", displayName: PREPARATION, description: "d Imported by Intune Hydration Kit" };
    const ownerReads = (sent: Sent[]) => sent.filter((request) => request.method === "GET" && request.url.includes("/owners"));

    it("adds the owner when the recovered group has no owner", async () => {
      const sent = serveTenant({ createGroup: [refused(500)], groups: [RECOVERED] });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(groupCreates(sent)).toHaveLength(1);
      expect(ownerReads(sent).map((request) => request.url)).toEqual(["/beta/groups/recovered-group/owners?$select=id"]);
      expect(ownerAdds(sent)).toEqual([
        { method: "POST", url: "/v1.0/groups/recovered-group/owners/$ref", body: { "@odata.id": OWNER_URL } },
      ]);
      expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "recovered-group" } });
      expect(tasks[0].warning).toBeUndefined();
    });

    it("sends no owner add when the recovered group has the owner", async () => {
      const sent = serveTenant({
        createGroup: [refused(500)],
        groups: [RECOVERED],
        owners: () => HttpResponse.json({ value: [{ id: "someone-else" }, { id: SP_ID }] }),
      });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(ownerReads(sent)).toHaveLength(1);
      expect(ownerAdds(sent)).toEqual([]);
      expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "recovered-group" } });
      expect(tasks[0].warning).toBeUndefined();
    });

    it("reports the group as created with a warning when the owner add fails", async () => {
      const sent = serveTenant({ createGroup: [refused(500)], groups: [RECOVERED], addOwner: [refused(403)] });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(groupCreates(sent)).toHaveLength(1);
      expect(ownerAdds(sent)).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        status: "success",
        createdObject: { id: "recovered-group" },
        warning: "Created, but the service principal owner was not added: [403] Refused with 403",
      });
    });

    it("adds the owner when the owner list cannot be read", async () => {
      const sent = serveTenant({ createGroup: [refused(500)], groups: [RECOVERED], owners: refused(403) });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(ownerAdds(sent)).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "recovered-group" } });
      expect(tasks[0].warning).toBeUndefined();
    });

    it.each([
      ["old space-separated marker", "d Imported by Intune Hydration Kit"],
      ["new hyphen-separated marker", "d - Imported by Intune Hydration Kit"],
      ["legacy hyphenated marker", "d Imported by Intune-Hydration-Kit"],
    ])("recovers a group with the %s and adds the owner", async (_label, description) => {
      const sent = serveTenant({ createGroup: [refused(500)], groups: [{ ...RECOVERED, description }] });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(groupCreates(sent)).toHaveLength(1);
      expect(ownerReads(sent).map((request) => request.url)).toEqual(["/beta/groups/recovered-group/owners?$select=id"]);
      expect(ownerAdds(sent)).toEqual([
        { method: "POST", url: "/v1.0/groups/recovered-group/owners/$ref", body: { "@odata.id": OWNER_URL } },
      ]);
      expect(tasks[0]).toMatchObject({ status: "success", createdObject: { id: "recovered-group" } });
      expect(tasks[0].warning).toBeUndefined();
    });

    it("does not take a group with the same name and no hydration marker", async () => {
      const sent = serveTenant({ createGroup: [refused(500)], groups: [{ ...RECOVERED, description: "Made by an administrator" }] });
      const tasks = [task(PREPARATION)];

      await execute(tasks, context());

      expect(groupCreates(sent)).toHaveLength(1);
      expect(ownerReads(sent)).toEqual([]);
      expect(ownerAdds(sent)).toEqual([]);
      expect(tasks[0]).toMatchObject({ status: "failed", errorStatus: 500 });
      expect(tasks[0].createdObject).toBeUndefined();
    });
  });

  it("fails when Graph refuses the create with the owner and the create without it", async () => {
    const sent = serveTenant({ createGroup: [refused(403), () => graphError(403, "Insufficient privileges", "Authorization_RequestDenied")] });
    const tasks = [task(PREPARATION)];

    await execute(tasks, context());

    expect(groupCreates(sent)).toHaveLength(2);
    expect(ownerAdds(sent)).toEqual([]);
    expect(tasks[0]).toMatchObject({
      status: "failed",
      error: "[403] Insufficient privileges",
      errorStatus: 403,
      errorCode: "Authorization_RequestDenied",
    });
    expect(tasks[0].warning).toBeUndefined();
  });

  it.each([
    ["old space-separated marker", "d Imported by Intune Hydration Kit"],
    ["new hyphen-separated marker", "d - Imported by Intune Hydration Kit"],
    ["legacy hyphenated marker", "d Imported by Intune-Hydration-Kit"],
  ])("recognizes and deletes a group with the %s", async (_label, description) => {
    const sent = serveTenant({ groupByIdDescription: description });
    const tasks = [task(PREPARATION, "delete")];

    await execute(tasks, context({
      operationMode: "delete",
      cachedIntuneGroups: [{ ...EXISTING_GROUP, description }],
    }));

    expect(servicePrincipalRequests(sent)).toEqual([]);
    expect(sent.filter((request) => request.method !== "GET")).toEqual([
      { method: "DELETE", url: "/v1.0/groups/existing-group", body: undefined },
    ]);
    expect(tasks[0].status).toBe("success");
  });

  it("blocks deletion of a group without a hydration marker", async () => {
    const sent = serveTenant({ groupByIdDescription: "Made by an administrator" });
    const tasks = [task(PREPARATION, "delete")];

    await execute(tasks, context({
      operationMode: "delete",
      cachedIntuneGroups: [{ ...EXISTING_GROUP, description: "Made by an administrator" }],
    }));

    expect(sent.filter((request) => request.method !== "GET")).toEqual([]);
    expect(tasks[0]).toMatchObject({ status: "skipped", skipKind: "blocked" });
  });

  // The next four tests are guards. They pass before and after the change.
  it("guard: a preview sends no request", async () => {
    const sent = serveTenant();
    const tasks = [task(PILOT), task(PREPARATION)];

    await execute(tasks, context({ isPreview: true }));

    expect(sent).toEqual([]);
    expect(tasks.map((item) => item.status)).toEqual(["success", "success"]);
  });

  it("guard: a delete does not read the service principal", async () => {
    const sent = serveTenant();
    const tasks = [task(PREPARATION, "delete")];

    await execute(tasks, context({ operationMode: "delete", cachedIntuneGroups: [EXISTING_GROUP] }));

    expect(servicePrincipalRequests(sent)).toEqual([]);
    expect(sent.filter((request) => request.method !== "GET")).toEqual([
      { method: "DELETE", url: "/v1.0/groups/existing-group", body: undefined },
    ]);
    expect(tasks[0].status).toBe("success");
  });

  it("guard: an existing flagged group is skipped and gets no owner request", async () => {
    const sent = serveTenant();
    const tasks = [task(PREPARATION)];

    await execute(tasks, context({ cachedIntuneGroups: [EXISTING_GROUP] }));

    expect(sent).toEqual([]);
    expect(tasks[0]).toMatchObject({ status: "skipped", skipKind: "noOp" });
  });

  it("guard: an update of an existing flagged group sends no service principal and no owner request", async () => {
    const sent = serveTenant();
    const tasks = [task(PREPARATION)];

    await execute(tasks, context({ updateExisting: true, cachedIntuneGroups: [EXISTING_GROUP] }));

    expect(servicePrincipalRequests(sent)).toEqual([]);
    expect(ownerAdds(sent)).toEqual([]);
    expect(groupCreates(sent)).toEqual([]);
    expect(tasks[0].status).not.toBe("failed");
    expect(tasks[0].warning).toBeUndefined();
  });

  describe("bundled group templates loaded through the real template loader", () => {
    it("sends the Autopilot device preparation static group with the shared hyphen separator", async () => {
      const restoreFetch = serveTemplateFiles();
      const staticGroups = await fetchStaticGroups().finally(restoreFetch);
      const prepTemplate = staticGroups.find((group) => group.displayName === PREPARATION);

      expect(prepTemplate?.description).toBe(
        "Autopilot device preparation assignment group - Imported by Intune Hydration Kit"
      );

      cacheTemplates("groups", staticGroups);
      const sent = serveTenant();
      const result = await executeGroupTask(task(PREPARATION), context());

      expect(result.success).toBe(true);
      expect(result.skipped).toBe(false);
      expect(result.warning).toBeUndefined();
      expect(groupCreates(sent)).toEqual([
        expect.objectContaining({
          method: "POST",
          url: "/v1.0/groups",
          body: expect.objectContaining({
            displayName: PREPARATION,
            description: "Autopilot device preparation assignment group - Imported by Intune Hydration Kit",
            [OWNER_BIND]: [OWNER_URL],
          }),
        }),
      ]);
    });

    it("sends a bundled dynamic group template with the shared hyphen separator", async () => {
      const dynamicGroupName = "[IHD] Intune - Autopilot Devices";
      const restoreFetch = serveTemplateFiles();
      const dynamicGroups = await fetchDynamicGroups().finally(restoreFetch);
      const dynamicTemplate = dynamicGroups.find((group) => group.displayName === dynamicGroupName);

      expect(dynamicTemplate?.description).toBe(
        "All devices enrolled via Windows Autopilot - Imported by Intune Hydration Kit"
      );

      cacheTemplates("groups", dynamicGroups);
      const sent = serveTenant();
      const result = await executeGroupTask(task(dynamicGroupName), context());

      expect(result.success).toBe(true);
      expect(result.skipped).toBe(false);
      expect(groupCreates(sent)).toEqual([
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({
            displayName: dynamicGroupName,
            description: "All devices enrolled via Windows Autopilot - Imported by Intune Hydration Kit",
          }),
        }),
      ]);
    });
  });
});
