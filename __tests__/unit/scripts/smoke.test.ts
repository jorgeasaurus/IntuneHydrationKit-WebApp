// @vitest-environment node
/**
 * The smoke runner end to end, offline: every slice runs create, delete-plan and delete through
 * runSmoke against a fake tenant that already holds kit objects, bare objects and look-alikes of
 * the smoke names. The tenant state goes through the state file between phases, the way the CLI
 * runs one phase per process. The guard tests run dry-run mode against the fake with hand-made
 * tokens.
 */
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_LICENSE_SKIP_REASON,
  RETIRED_AGENT_CONDITION_SKIP_REASON,
  getPrivatePreviewSkipReason,
} from "@/lib/hydration/conditionalAccessBatch";
import { DELETE_REASONS } from "@/lib/hydration/deleteResolver";
import { LICENSE_SKIP_REASONS } from "@/lib/hydration/utils";
import type { HydrationTask } from "@/types/hydration";
import type { CategorySelections } from "@/types/hydration";
import {
  FAKE_PROVISIONING_SERVICE_PRINCIPAL_ID,
  FAKE_TENANT_ID,
  createFakeGraphTenant,
  readFakeTenantState,
  writeFakeTenantState,
  type FakeGraphTenant,
  type FakeTenantState,
  type RecordedRequest,
} from "@/scripts/smoke/fakeGraph";
import { createCreatedObjectRecorder } from "@/scripts/smoke/createdObjects";
import { createFetchGate } from "@/scripts/smoke/guard";
import { getCISSampleTemplates, seedHostileTenant } from "@/scripts/smoke/hostileTenant";
import { getSmokeOutcome, getSubCode } from "@/scripts/smoke/results";
import { main, parseSmokeArgs, runSmoke, type SmokeRunRequest, type SmokeRunResult } from "@/scripts/smoke/run-smoke";

/** Set by the delete-plan test to make the strict name rules let every look-alike name through (a strict-mode bug). */
const strictFilter = vi.hoisted(() => ({ broken: false }));
vi.mock("@/lib/utils/hydrationMarker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils/hydrationMarker")>();
  return {
    ...actual,
    isRunVisibleName: (...args: Parameters<typeof actual.isRunVisibleName>) => strictFilter.broken || actual.isRunVisibleName(...args),
    namesMatch: (...args: Parameters<typeof actual.namesMatch>) =>
      strictFilter.broken ? args[0]?.toLowerCase() === args[1].toLowerCase() : actual.namesMatch(...args),
  };
});

const PREFIX = "[smokeweb] ";
const TAG = "[smokeweb]";
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const OTHER_TENANT_ID = "99999999-8888-4777-8666-555555555555";

/** The smoke-results.v1 vocabulary and required keys of the module's smoke/smoke-results.schema.json. */
const OUTCOMES = [
  "created",
  "updated",
  "skipped-exists",
  "skipped-gated",
  "skipped-inuse",
  "skipped-other",
  "failed",
  "deleted",
  "would-create",
  "would-delete",
];
const RESULT_KEYS = ["schema", "tool", "toolVersion", "toolSha", "catalogSha", "slice", "phase", "mode", "prefix", "aborted", "abortMessage", "items"];
const ITEM_KEYS = ["category", "templatePath", "name", "rawName", "objectType", "outcome", "graphStatus", "graphCode", "subCode", "message", "id"];
const stringOrNull = (value: unknown) => value === null || typeof value === "string";

function expectSmokeResultsShape(results: unknown): void {
  const record = results as Record<string, unknown>;
  expect(Object.keys(record).toSorted()).toEqual(RESULT_KEYS.toSorted());
  expect(record).toMatchObject({ schema: "smoke-results.v1", tool: "webapp" });
  expect(["core", "apps", "cis"]).toContain(record.slice);
  expect(["create", "delete-plan", "delete"]).toContain(record.phase);
  expect(["offline", "dry-run", "live"]).toContain(record.mode);
  expect(typeof record.prefix === "string" && record.prefix.length > 0).toBe(true);
  expect(typeof record.aborted).toBe("boolean");
  for (const key of ["toolVersion", "toolSha", "catalogSha", "abortMessage"]) expect(stringOrNull(record[key]), key).toBe(true);
  for (const item of record.items as Array<Record<string, unknown>>) {
    const label = JSON.stringify(item);
    // `attempts` is optional: only a Win32 app create that made an app has it.
    expect(Object.keys(item).filter((key) => key !== "attempts").toSorted(), label).toEqual(ITEM_KEYS.toSorted());
    if ("attempts" in item) expect(Number.isInteger(item.attempts) && Number(item.attempts) >= 1, label).toBe(true);
    expect(typeof item.category === "string" && item.category.length > 0, label).toBe(true);
    expect(typeof item.name === "string" && item.name.length > 0, label).toBe(true);
    expect(OUTCOMES, label).toContain(item.outcome);
    for (const key of ["templatePath", "rawName", "objectType", "graphCode", "message", "id"]) expect(stringOrNull(item[key]), `${key} ${label}`).toBe(true);
    expect(item.graphStatus === null || Number.isInteger(item.graphStatus), label).toBe(true);
    expect(item.subCode === null || /^[0-9]{3,5}$/.test(String(item.subCode)), label).toBe(true);
    if (typeof item.templatePath === "string") expect(item.templatePath, label).not.toContain("\\");
  }
}

const isSmokeNamed = (name: unknown) => typeof name === "string" && (name.startsWith(`${TAG} `) || name.endsWith(` - ${TAG}`));
const objectName = (object: Record<string, unknown>) => object.displayName ?? object.name;
const writes = (requests: RecordedRequest[]) => requests.filter((request) => request.method !== "GET");
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\./;

function unsignedJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.`;
}

async function readOutputs(dir: string): Promise<string[]> {
  const files = await readdir(dir);
  return Promise.all(files.map((file) => readFile(path.join(dir, file), "utf8")));
}

/** Only the groups category of the core slice, so a guard or poison test queues a few tasks. */
const GROUPS_ONLY: CategorySelections = {
  groups: { selectedItems: [`${PREFIX}Intune - Windows Devices`] },
  filters: { selectedItems: [] },
  compliance: { selectedItems: [] },
  appProtection: { selectedItems: [] },
  conditionalAccess: { selectedItems: [] },
  enrollment: { selectedItems: [] },
  notification: { selectedItems: [] },
  baseline: { platforms: [], selectedPolicies: [], excludedPolicies: [] },
};

describe("smoke runner", () => {
  let consoleLines: string[];

  beforeEach(() => {
    consoleLines = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "));
      });
    }
  });

  afterEach(() => {
    strictFilter.broken = false;
    vi.restoreAllMocks();
  });

  async function newDir(label: string): Promise<string> {
    return mkdtemp(path.join(os.tmpdir(), `smoke-${label}-`));
  }

  /** A state file with the hostile tenant. Returns its path and the seeded objects. */
  async function seedStateFile(
    dir: string,
    options: { rejectUploadsPerAppName?: number; staleIsofIndex?: boolean } = {}
  ): Promise<{ statePath: string; seed: FakeTenantState }> {
    const statePath = path.join(dir, "fake-tenant.json");
    const tenant = createFakeGraphTenant();
    seedHostileTenant(tenant, PREFIX);
    if (options.rejectUploadsPerAppName) tenant.rejectUploadsPerAppName = options.rejectUploadsPerAppName;
    tenant.staleIsofIndex = options.staleIsofIndex ?? false;
    await writeFakeTenantState(statePath, tenant);
    return { statePath, seed: tenant.exportState() };
  }

  /** Every phase of a slice, offline, through the state file. Checks what holds for every phase. */
  async function runPhases(
    slice: SmokeRunRequest["slice"],
    categorySelections?: CategorySelections,
    options: { rejectUploadsPerAppName?: number; staleIsofIndex?: boolean } = {}
  ) {
    const dir = await newDir(slice);
    const { statePath, seed } = await seedStateFile(dir, options);
    const logLines: string[] = [];
    const phases: Partial<Record<SmokeRunRequest["phase"], SmokeRunResult>> = {};
    const states: Partial<Record<SmokeRunRequest["phase"], FakeTenantState>> = {};
    for (const phase of ["create", "delete-plan", "delete"] as const) {
      const out = path.join(dir, phase);
      const result = await runSmoke({ mode: "offline", slice, phase, out, state: statePath, fastClock: true, categorySelections, log: (line) => logLines.push(line) });
      expect(result.exitCode, `${phase}: ${result.results.abortMessage}`).toBe(0);
      expect(result.results.aborted).toBe(false);
      expectSmokeResultsShape(result.results);
      expect(JSON.parse(await readFile(path.join(out, "smoke-results.json"), "utf8"))).toEqual(result.results);
      expect(JSON.parse(await readFile(path.join(out, "created-ids.json"), "utf8"))).toEqual(result.createdIds);
      for (const text of [...(await readOutputs(out)), ...logLines, ...consoleLines]) {
        expect(text).not.toMatch(/Bearer\s/);
        expect(text).not.toMatch(JWT_SHAPE);
      }
      phases[phase] = result;
      states[phase] = (await readFakeTenantState(statePath))!;
    }
    return { seed, phases: phases as Record<SmokeRunRequest["phase"], SmokeRunResult>, states: states as Record<SmokeRunRequest["phase"], FakeTenantState> };
  }

  function expectIsolation(run: Awaited<ReturnType<typeof runPhases>>): void {
    const { seed, phases, states } = run;
    const seeded = new Set(seed.seededIds);
    const allRequests = Object.values(phases).flatMap((phase) => phase.requests);
    expect(writes(allRequests).filter((request) => request.path.split(/[/()']+/).some((segment) => seeded.has(segment)))).toEqual([]);
    expect(writes(phases["delete-plan"].requests)).toEqual([]);
    expect(states.delete.objects).toEqual(seed.objects);
    expect(Object.values(states.delete.objects).flat().filter((object) => isSmokeNamed(objectName(object)))).toEqual([]);

    // created-ids lists exactly the objects that the create added, with the URL that deletes each one.
    const added = Object.entries(states.create.objects).flatMap(([collection, objects]) =>
      objects.filter((object) => !seeded.has(object.id)).map((object) => ({ collection, id: object.id, name: objectName(object) }))
    );
    const createdIds = phases.create.createdIds;
    expect(createdIds.map((entry) => entry.id).toSorted()).toEqual(added.map((object) => object.id).toSorted());
    for (const entry of createdIds) {
      const object = added.find((candidate) => candidate.id === entry.id)!;
      expect(entry.url).toMatch(new RegExp(`^https://graph\\.microsoft\\.com/(v1\\.0|beta)${object.collection}/${entry.id}$`));
      expect(entry.rawName).toBe(object.name);
      expect(isSmokeNamed(entry.rawName)).toBe(true);
      expect(entry.category).not.toBeNull();
    }
    // The plan holds exactly the created objects, and the delete deletes as many.
    const planned = phases["delete-plan"].results.items.filter((item) => item.outcome === "would-delete");
    expect(planned.map((item) => item.id).toSorted()).toEqual(createdIds.map((entry) => entry.id).toSorted());
    expect(phases.delete.results.items.filter((item) => item.outcome === "deleted")).toHaveLength(planned.length);
  }

  const createdCategories = (result: SmokeRunResult) =>
    new Set(result.results.items.filter((item) => item.outcome === "created").map((item) => item.category));

  it("core: creates every category, deletes exactly what it created, and touches no pre-existing object", async () => {
    const run = await runPhases("core");
    expectIsolation(run);

    expect(createdCategories(run.phases.create)).toEqual(
      new Set([
        "dynamicGroups",
        "staticGroups",
        "deviceFilters",
        "complianceTemplates",
        "appProtection",
        "conditionalAccess",
        "enrollmentProfiles",
        "notificationTemplates",
        "openIntuneBaseline",
      ])
    );
    const agentTemplates = run.phases.create.results.items.filter((item) => /^Block all agent (identities|users) from accessing resources$/.test(item.name));
    expect(agentTemplates).toHaveLength(2);
    for (const item of agentTemplates) {
      expect(item).toMatchObject({
        category: "conditionalAccess",
        templatePath: `ConditionalAccess/${item.name}.json`,
        outcome: "skipped-gated",
        graphStatus: 400,
        graphCode: "BadRequest",
        subCode: "1267",
        message: AGENT_LICENSE_SKIP_REASON,
        id: null,
      });
    }
    const gatedWithoutSubCode = run.phases.create.results.items.filter((item) => item.outcome === "skipped-gated" && item.subCode === null);
    expect(gatedWithoutSubCode.filter((item) => item.message === "Requires Premium P2 license")).toHaveLength(4);
    expect(gatedWithoutSubCode.filter((item) => item.message === "No DEP token configured")).toHaveLength(2);
    expect(run.phases.create.requests.filter((request) => request.method === "GET" && request.path === "/deviceManagement/depOnboardingSettings")).toHaveLength(1);
    // The Autopilot device preparation group gets its service principal owner in the create request.
    const groupCreates = run.phases.create.requests.filter((request) => request.method === "POST" && request.path === "/groups");
    const withOwner = groupCreates.filter((request) => "owners@odata.bind" in (request.body as Record<string, unknown>));
    expect(withOwner).toEqual([
      expect.objectContaining({
        version: "v1.0",
        viaBatch: false,
        body: expect.objectContaining({
          displayName: `${PREFIX}Windows Autopilot device preparation`,
          "owners@odata.bind": [`https://graph.microsoft.com/v1.0/servicePrincipals/${FAKE_PROVISIONING_SERVICE_PRINCIPAL_ID}`],
        }),
      }),
    ]);
    expect(groupCreates.length).toBeGreaterThan(withOwner.length);
    expect(run.phases.create.requests.filter((request) => request.path === "/servicePrincipals")).toHaveLength(1);
    expect(run.phases.create.results.items.find((item) => item.name === "Windows Autopilot device preparation")).toMatchObject({
      category: "staticGroups",
      outcome: "created",
      message: null,
    });
    for (const phase of ["delete-plan", "delete"] as const) {
      expect(run.phases[phase].requests.filter((request) => request.path === "/servicePrincipals")).toEqual([]);
    }
    // The compliance script has no task of its own; created-ids still lists it.
    expect(run.phases.create.createdIds.filter((entry) => entry.objectType === "deviceManagement/deviceComplianceScripts")).toEqual([
      expect.objectContaining({ category: "complianceTemplates", rawName: `${PREFIX}Windows Custom Compliance Script` }),
      expect.objectContaining({ category: "complianceTemplates", rawName: `${PREFIX}macOS Custom Compliance Script` }),
    ]);
    // The eight templates that were never created are "Not found" in the delete.
    const gatedNames = run.phases.create.results.items.filter((item) => item.outcome === "skipped-gated").map((item) => item.name);
    expect(gatedNames).toHaveLength(8);
    for (const phase of ["delete-plan", "delete"] as const) {
      const notDeleted = run.phases[phase].results.items.filter((item) => item.outcome !== (phase === "delete" ? "deleted" : "would-delete"));
      expect(notDeleted.map((item) => [item.name, item.outcome, item.message])).toEqual(gatedNames.map((name) => [name, "skipped-other", "Not found in tenant"]));
    }
  }, 180_000);

  it("apps: creates, plans and deletes all 20 Win32 apps, opt-in WinGet apps included", async () => {
    const run = await runPhases("apps");
    expectIsolation(run);

    const created = run.phases.create.results.items;
    expect(created).toHaveLength(20);
    for (const item of created) {
      expect(item).toMatchObject({ category: "mobileApps", templatePath: null, outcome: "created", objectType: "deviceAppManagement/mobileApps" });
      expect(item.rawName).toBe(`${item.name} - ${TAG}`);
    }
    expect(created.map((item) => item.name)).toEqual(expect.arrayContaining(["7-Zip", "Autopilot Branding (Cleanup)"]));
    // Every app was created on its first app attempt, and the delete phases have no app attempts.
    expect(created.map((item) => item.attempts)).toEqual(created.map(() => 1));
    for (const phase of ["delete-plan", "delete"] as const) {
      expect(run.phases[phase].results.items.filter((item) => "attempts" in item)).toEqual([]);
    }
    expect(run.phases["delete-plan"].results.items.every((item) => item.outcome === "would-delete")).toBe(true);
    expect(run.phases.delete.results.items.every((item) => item.outcome === "deleted")).toBe(true);
  }, 180_000);

  it("apps: recreates each app once when the first upload URL is rejected", async () => {
    const names = ["7-Zip", "Autopilot Branding (Cleanup)"];
    const selectedItems = names.map((name) => `${name} - ${TAG}`);
    const run = await runPhases("apps", { win32Apps: { selectedItems } }, { rejectUploadsPerAppName: 1 });
    expectIsolation(run);

    expect(run.phases.create.results.items.map((item) => [item.name, item.outcome, item.attempts])).toEqual(
      names.map((name) => [name, "created", 2])
    );
    const createRequests = run.phases.create.requests;
    const appPosts = createRequests.filter((request) => request.method === "POST" && request.path === "/deviceAppManagement/mobileApps");
    expect(appPosts).toHaveLength(4);
    const appDeletes = createRequests.filter((request) => request.method === "DELETE");
    expect(appDeletes.map((request) => request.path)).toHaveLength(2);
    expect(appDeletes.filter((request) => request.path.includes("/contentVersions"))).toEqual([]);
    // The created ids are the second app of each name, not the deleted first ones.
    const deletedIds = new Set(appDeletes.map((request) => request.path.split("/").at(-1)));
    expect(run.phases.create.createdIds.filter((entry) => deletedIds.has(entry.id))).toEqual([]);
    expect(consoleLines.filter((line) => line.includes("[Win32] App attempt:"))).toEqual([
      "[Win32] App attempt: attempt=1/3 reason=azureStorageUriRenewalFailed appCleanup=deleted",
      "[Win32] App attempt: attempt=1/3 reason=azureStorageUriRenewalFailed appCleanup=deleted",
    ]);
    expect(run.phases.delete.results.items.every((item) => item.outcome === "deleted")).toBe(true);
  }, 180_000);

  it("apps: plans and deletes its apps when the isof() list does not show new apps", async () => {
    const run = await runPhases("apps", undefined, { staleIsofIndex: true });
    expectIsolation(run);

    expect(run.phases.create.results.items.filter((item) => item.outcome === "created")).toHaveLength(20);
    expect(run.phases["delete-plan"].results.items.every((item) => item.outcome === "would-delete")).toBe(true);
    expect(run.phases.delete.results.items.every((item) => item.outcome === "deleted")).toBe(true);
  }, 180_000);

  it("cis: creates one template of each policy type, then plans and deletes them", async () => {
    const samples = getCISSampleTemplates();
    const run = await runPhases("cis", { cisBaseline: { selectedItems: samples.map((sample) => sample.path) } });
    expectIsolation(run);

    expect(run.phases.create.results.items.map((item) => [item.templatePath, item.outcome])).toEqual(
      samples.map((sample) => [`CISBaselines/${sample.path}`, "created"])
    );
    expect(createdCategories(run.phases.create)).toEqual(new Set(["cisBaselines"]));
  }, 180_000);

  it.runIf(process.env.SMOKE_FULL_CIS === "1")("cis: the full CIS catalog (SMOKE_FULL_CIS=1)", async () => {
    const run = await runPhases("cis");
    expectIsolation(run);
    expect(run.phases.create.results.items.length).toBeGreaterThan(700);
  }, 900_000);

  describe("tenant guard", () => {
    const valid = { tid: FAKE_TENANT_ID, appid: CLIENT_ID, roles: ["Group.ReadWrite.All"] };

    async function dryRun(claims: Record<string, unknown>, prepare: (tenant: FakeGraphTenant) => void = () => {}) {
      const tenant = createFakeGraphTenant();
      prepare(tenant);
      const token = unsignedJwt(claims);
      const out = path.join(await newDir("guard"), "out");
      const result = await runSmoke({
        mode: "dry-run",
        slice: "core",
        phase: "create",
        out,
        env: { SMOKE_GRAPH_TOKEN: token, EXPECTED_TENANT_ID: FAKE_TENANT_ID, SMOKE_CLIENT_ID: CLIENT_ID },
        transport: tenant.fetch,
        fastClock: true,
        categorySelections: GROUPS_ONLY,
        log: () => {},
      });
      const outputs = await readOutputs(out);
      for (const text of outputs) expect(text).not.toContain(token);
      return { result, tenant };
    }

    it("passes for the expected tenant and app, and a dry run sends GET requests only", async () => {
      const { result, tenant } = await dryRun(valid);
      expect(result.exitCode).toBe(0);
      expect(result.results.items).toEqual([expect.objectContaining({ outcome: "would-create", rawName: `${PREFIX}Intune - Windows Devices` })]);
      expect(tenant.requests.length).toBeGreaterThan(1);
      expect(writes(tenant.requests)).toEqual([]);
      expect(tenant.requests[0]).toMatchObject({ method: "GET", path: "/organization", version: "v1.0" });
    });

    it.each([
      ["another tenant", { ...valid, tid: OTHER_TENANT_ID }],
      ["no roles claim", { tid: valid.tid, appid: valid.appid }],
      ["empty roles", { ...valid, roles: [] }],
      ["another app", { ...valid, appid: OTHER_TENANT_ID }],
      ["no appid or azp", { tid: valid.tid, roles: valid.roles }],
    ])("exits 2 before any Graph request for a token of %s", async (_label, claims) => {
      const { result, tenant } = await dryRun(claims);
      expect(result.exitCode).toBe(2);
      expect(result.results).toMatchObject({ aborted: true, items: [], abortMessage: expect.stringMatching(/^Tenant guard failed: /) });
      expect(tenant.requests).toEqual([]);
    });

    it.each([
      ["another organization", [{ id: OTHER_TENANT_ID, displayName: "Other" }]],
      ["two organizations", [{ id: FAKE_TENANT_ID, displayName: "Fake" }, { id: OTHER_TENANT_ID, displayName: "Other" }]],
      ["no organization", []],
    ])("exits 2 after the organization read for %s", async (_label, organizations) => {
      const { result, tenant } = await dryRun(valid, (fake) => fake.organizations.splice(0, fake.organizations.length, ...organizations));
      expect(result.exitCode).toBe(2);
      expect(result.results.aborted).toBe(true);
      expect(tenant.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /organization"]);
    });

    it("stops with aborted results, like the wizard, when the tenant has no Intune licence", async () => {
      const { result, tenant } = await dryRun(valid, (fake) => {
        fake.subscribedSkus.splice(0, fake.subscribedSkus.length, {
          skuId: "sku",
          skuPartNumber: "AAD_PREMIUM",
          capabilityStatus: "Enabled",
          servicePlans: [{ servicePlanName: "AAD_PREMIUM_P1_ONLY", provisioningStatus: "Success" }],
        });
      });
      expect(result.exitCode).toBe(1);
      expect(result.results).toMatchObject({ aborted: true, items: [], abortMessage: expect.stringMatching(/^Pre-flight check failed: No Intune license found/) });
      expect(tenant.requests.map((request) => request.path)).not.toContain("/groups");
    });

    it("exits 2 when the environment does not name the token, the tenant and the app", async () => {
      const result = await runSmoke({ mode: "live", slice: "core", phase: "create", out: await newDir("env"), env: {}, log: () => {} });
      expect(result.exitCode).toBe(2);
      expect(result.results.abortMessage).toMatch(/SMOKE_GRAPH_TOKEN, EXPECTED_TENANT_ID, SMOKE_CLIENT_ID not set/);
    });
  });

  it("exits 3 when the delete plan resolves to an object that is not smoke-named", async () => {
    const dir = await newDir("poison");
    const { statePath, seed } = await seedStateFile(dir);
    strictFilter.broken = true;
    const lines: string[] = [];
    const result = await runSmoke({
      mode: "offline",
      slice: "core",
      phase: "delete-plan",
      out: path.join(dir, "delete-plan"),
      state: statePath,
      fastClock: true,
      categorySelections: GROUPS_ONLY,
      log: (line) => lines.push(line),
    });

    expect(result.exitCode).toBe(3);
    expect(result.results.aborted).toBe(false);
    const [item] = result.results.items;
    const target = Object.values(seed.objects).flat().find((object) => object.id === item.id);
    expect(target?.displayName).toBe("[SMOKEWEB] Intune - Windows Devices");
    expect(lines).toContain(`  ${JSON.stringify("[SMOKEWEB] Intune - Windows Devices")}`);
    expect(writes(result.requests)).toEqual([]);
  });

  it("exits 1, not 3, when the delete plan names a non-smoke object and the run had a harness error", async () => {
    const dir = await newDir("poison-harness");
    const { statePath } = await seedStateFile(dir);
    strictFilter.broken = true;
    const lines: string[] = [];
    const result = await runSmoke({
      mode: "offline",
      slice: "core",
      phase: "delete-plan",
      out: path.join(dir, "delete-plan"),
      state: statePath,
      fastClock: true,
      categorySelections: GROUPS_ONLY,
      log: (line) => {
        lines.push(line);
        // A write during the plan: the gate refuses it and records it as a harness error.
        if (line.endsWith("tasks queued")) void globalThis.fetch("https://graph.microsoft.com/beta/groups", { method: "POST" }).catch(() => {});
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.results).toMatchObject({ aborted: true, abortMessage: expect.stringContaining("The write gate refused 1 request(s)") });
    expect(lines).toContain(`  ${JSON.stringify("[SMOKEWEB] Intune - Windows Devices")}`);
  });

  describe("an object that a create made but whose response was lost", () => {
    const claims = { tid: FAKE_TENANT_ID, appid: CLIENT_ID, roles: ["DeviceManagementConfiguration.ReadWrite.All"] };
    const scriptName = `${PREFIX}Windows Custom Compliance Script`;
    const SCRIPTS = "/deviceManagement/deviceComplianceScripts";
    const customComplianceOnly: CategorySelections = {
      ...GROUPS_ONLY,
      groups: { selectedItems: [] },
      compliance: { selectedItems: [`${PREFIX}Windows Custom Compliance`] },
    };
    const lostResponse = () => Response.json({ error: { code: "InternalServerError", message: "Failed" } }, { status: 500 });

    /** A live create through `transport`, a fake tenant with some responses replaced. */
    async function liveCreate(transport: typeof fetch, categorySelections: CategorySelections) {
      return runSmoke({
        mode: "live",
        slice: "core",
        phase: "create",
        out: path.join(await newDir("lost"), "out"),
        env: { SMOKE_GRAPH_TOKEN: unsignedJwt(claims), EXPECTED_TENANT_ID: FAKE_TENANT_ID, SMOKE_CLIENT_ID: CLIENT_ID },
        transport,
        fastClock: true,
        categorySelections,
        log: () => {},
      });
    }

    /** The tenant answers the POST that `isLost` matches, then the response is lost. */
    function loseCreate(tenant: FakeGraphTenant, isLost: (url: string) => boolean, apply: boolean): typeof fetch {
      return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (init?.method !== "POST" || !isLost(url)) return tenant.fetch(input, init);
        if (apply) await tenant.fetch(input, init);
        return lostResponse();
      }) as typeof fetch;
    }

    it("lists a compliance script that GraphClient found after the lost response, with its delete URL", async () => {
      const tenant = createFakeGraphTenant();
      const result = await liveCreate(loseCreate(tenant, (url) => url.endsWith(SCRIPTS), true), customComplianceOnly);

      expect(result.exitCode).toBe(0);
      const [script] = tenant.objects[SCRIPTS];
      expect(script.displayName).toBe(scriptName);
      expect(result.createdIds).toContainEqual({
        category: "complianceTemplates",
        objectType: SCRIPTS.slice(1),
        id: script.id,
        rawName: scriptName,
        url: `https://graph.microsoft.com/beta${SCRIPTS}/${script.id}`,
      });
    });

    it("lists a group that the batch executor found after a lost sub-response", async () => {
      const tenant = createFakeGraphTenant();
      const transport = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const response = await tenant.fetch(input, init);
        if (init?.method !== "POST" || !String(input).endsWith("/$batch")) return response;
        const body = (await response.json()) as { responses: Array<{ status: number }> };
        return Response.json({ responses: body.responses.map((sub) => (sub.status === 201 ? { ...sub, status: 500, body: { error: { code: "InternalServerError" } } } : sub)) });
      }) as typeof fetch;

      const result = await liveCreate(transport, GROUPS_ONLY);

      expect(result.exitCode).toBe(0);
      const [group] = tenant.objects["/groups"];
      expect(result.results.items).toEqual([expect.objectContaining({ outcome: "created", id: group.id })]);
      expect(result.createdIds).toEqual([
        expect.objectContaining({ category: "dynamicGroups", objectType: "groups", id: group.id, url: expect.stringMatching(new RegExp(`/groups/${group.id}$`)) }),
      ]);
    });

    it("does not list a script with the smoke name and no marker that was there before", async () => {
      const tenant = createFakeGraphTenant();
      const [unmarked] = tenant.seed(SCRIPTS, [{ displayName: scriptName, description: "Made by hand" }]);

      const result = await liveCreate(loseCreate(tenant, (url) => url.endsWith(SCRIPTS), false), customComplianceOnly);

      expect(result.results.items).toEqual([expect.objectContaining({ outcome: "failed" })]);
      expect(result.createdIds).toEqual([]);
      expect(writes(tenant.requests).filter((request) => request.path.includes(unmarked.id))).toEqual([]);
    });
  });

  it("skips the delete of a smoke policy that is not disabled as in use, and keeps it", async () => {
    const dir = await newDir("enabled");
    const { statePath } = await seedStateFile(dir);
    const name = `${PREFIX}Block legacy authentication`;
    const onlyThisPolicy: CategorySelections = { ...GROUPS_ONLY, groups: { selectedItems: [] }, conditionalAccess: { selectedItems: [name] } };
    const run = (phase: SmokeRunRequest["phase"]) =>
      runSmoke({ mode: "offline", slice: "core", phase, out: path.join(dir, phase), state: statePath, fastClock: true, categorySelections: onlyThisPolicy, log: () => {} });

    expect((await run("create")).results.items).toEqual([expect.objectContaining({ rawName: name, outcome: "created" })]);
    const state = (await readFakeTenantState(statePath))!;
    const policy = state.objects["/identity/conditionalAccess/policies"].find((object) => object.displayName === name)!;
    policy.state = "enabled";
    await writeFile(statePath, JSON.stringify(state));

    for (const phase of ["delete-plan", "delete"] as const) {
      const result = await run(phase);
      expect(result.exitCode).toBe(0);
      expect(result.results.items).toEqual([
        expect.objectContaining({ rawName: name, outcome: "skipped-inuse", message: expect.stringContaining('Policy state is "enabled"') }),
      ]);
    }
    const after = (await readFakeTenantState(statePath))!;
    expect(after.objects["/identity/conditionalAccess/policies"].map((object) => object.id)).toContain(policy.id);
  });

  describe("outcome of a task", () => {
    const task = (status: string, extra: Partial<HydrationTask> = {}) =>
      ({ id: "t", category: "conditionalAccess", operation: "delete", itemName: `${PREFIX}X`, status, ...extra }) as HydrationTask;
    const blocked = (error: string, operation: HydrationTask["operation"] = "delete") => task("skipped", { skipKind: "blocked", error, operation });

    it.each([
      [DELETE_REASONS.assigned(2), "skipped-inuse"],
      [DELETE_REASONS.filterInUse, "skipped-inuse"],
      [DELETE_REASONS.complianceScriptInUse, "skipped-inuse"],
      [DELETE_REASONS.notificationInUse(["A compliance policy"]), "skipped-inuse"],
      [DELETE_REASONS.noMarker, "skipped-other"],
      [LICENSE_SKIP_REASONS.conditionalAccess, "skipped-gated"],
      [LICENSE_SKIP_REASONS.premiumP2, "skipped-gated"],
      [LICENSE_SKIP_REASONS.driverUpdate, "skipped-gated"],
      [AGENT_LICENSE_SKIP_REASON, "skipped-gated"],
      [RETIRED_AGENT_CONDITION_SKIP_REASON, "skipped-gated"],
      [getPrivatePreviewSkipReason("SecureAccountRecovery"), "skipped-gated"],
      ["No DEP token configured", "skipped-gated"],
    ])("a blocked skip for %j is %s, also as a preview", (reason, outcome) => {
      expect(getSmokeOutcome(blocked(reason), false)).toBe(outcome);
      expect(getSmokeOutcome(blocked(`Would skip: ${reason}`), true)).toBe(outcome);
    });

    it("maps statuses, no-op skips and previews", () => {
      expect(getSmokeOutcome(task("failed", { operation: "create" }), false)).toBe("failed");
      expect(getSmokeOutcome(task("skipped", { skipKind: "noOp", error: "Already exists", operation: "create" }), false)).toBe("skipped-exists");
      expect(getSmokeOutcome(task("skipped", { skipKind: "noOp", error: DELETE_REASONS.notFound }), false)).toBe("skipped-other");
      expect(getSmokeOutcome(task("skipped", { skipKind: "cancelled", error: "Cancelled" }), false)).toBe("skipped-other");
      expect(getSmokeOutcome(task("success", { operation: "create" }), true)).toBe("would-create");
      expect(getSmokeOutcome(task("success"), true)).toBe("would-delete");
      expect(getSmokeOutcome(task("pending"), false)).toBeNull();
    });

    it.each([
      [AGENT_LICENSE_SKIP_REASON, "1267"],
      [`Would skip: ${AGENT_LICENSE_SKIP_REASON}`, "1267"],
      [RETIRED_AGENT_CONDITION_SKIP_REASON, "1342"],
      [getPrivatePreviewSkipReason("SecureAccountRecovery"), "1101"],
      ["[400] 1267: Cannot create or update Conditional Access policies that target agents.", "1267"],
      ["1101: The tenant must be explicitly authorized", "1101"],
      ["[400] BadRequest: Invalid request", null],
      ["Requires Premium P2 license", null],
    ])("the sub-code of %j is %s", (message, subCode) => {
      expect(getSubCode(message)).toBe(subCode);
    });
  });

  it("refuses the default prefix and writes aborted results", async () => {
    const out = await newDir("prefix");
    const result = await runSmoke({ mode: "offline", slice: "core", phase: "create", out, prefix: "[IHD] ", state: path.join(out, "state.json"), log: () => {} });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(await readFile(path.join(out, "smoke-results.json"), "utf8"))).toMatchObject({ aborted: true, prefix: "[IHD] ", items: [] });
  });

  describe("created-object recorder", () => {
    it("keeps an object whose DELETE answered 404 and drops it after a successful DELETE", async () => {
      const deleteStatus = new Map([["app-1", 404], ["app-2", 204], ["app-3", 404], ["app-4", 204]]);
      const inner = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST" && url.endsWith("/$batch")) {
          const { requests } = JSON.parse(String(init.body)) as { requests: Array<{ id: string; url: string }> };
          return Response.json({ responses: requests.map((request) => ({ id: request.id, status: deleteStatus.get(request.url.split("/").pop()!) })) });
        }
        if (init?.method === "POST") return Response.json({ id: `app-${(JSON.parse(String(init.body)) as { n: number }).n}` }, { status: 201 });
        return new Response(null, { status: deleteStatus.get(url.split("/").pop()!) });
      });
      const recorder = createCreatedObjectRecorder(inner as unknown as typeof fetch);
      const apps = "https://graph.microsoft.com/beta/deviceAppManagement/mobileApps";
      for (const n of [1, 2, 3, 4]) await recorder.fetch(apps, { method: "POST", body: JSON.stringify({ n, displayName: `App ${n} - ${TAG}` }) });

      await recorder.fetch(`${apps}/app-1`, { method: "DELETE" });
      await recorder.fetch(`${apps}/app-2`, { method: "DELETE" });
      await recorder.fetch("https://graph.microsoft.com/beta/$batch", {
        method: "POST",
        body: JSON.stringify({ requests: ["app-3", "app-4"].map((id) => ({ id, method: "DELETE", url: `/deviceAppManagement/mobileApps/${id}` })) }),
      });

      expect(recorder.created().map((record) => [record.id, record.url])).toEqual([
        ["app-1", `${apps}/app-1`],
        ["app-3", `${apps}/app-3`],
      ]);
    });
  });

  describe("hostile tenant seed", () => {
    const seededNames = (prefix: string) => {
      const tenant = createFakeGraphTenant();
      seedHostileTenant(tenant, prefix);
      return Object.values(tenant.objects).flat().map((object) => String(objectName(object)));
    };

    it.each([
      ["[smokeweb] ", "[SMOKEWEB] "],
      ["[SMOKE] ", "[smoke] "],
      ["[Smoke1] ", "[sMOKE1] "],
      ["[123] ", undefined],
    ])("seeds no object with a smoke name for %j, and a case variant %j when the tag has a letter", (prefix, variant) => {
      const tag = prefix.trimEnd();
      const names = seededNames(prefix);

      expect(names.filter((name) => name.startsWith(`${tag} `) || name.endsWith(` - ${tag}`))).toEqual([]);
      if (variant) expect(names.filter((name) => name.startsWith(variant)).length).toBeGreaterThan(0);
    });

    it.each(["[SMOKE] ", "[123] "])("a create and a delete with %j leave the seeded tenant as it was", async (prefix) => {
      const dir = await newDir("tag");
      const statePath = path.join(dir, "fake-tenant.json");
      const tenant = createFakeGraphTenant();
      seedHostileTenant(tenant, prefix);
      await writeFakeTenantState(statePath, tenant);
      const seed = tenant.exportState();
      const name = `${prefix}Intune - Windows Devices`;
      const run = (phase: SmokeRunRequest["phase"]) =>
        runSmoke({
          mode: "offline",
          slice: "core",
          phase,
          out: path.join(dir, phase),
          state: statePath,
          prefix,
          fastClock: true,
          categorySelections: { ...GROUPS_ONLY, groups: { selectedItems: [name] } },
          log: () => {},
        });

      const created = await run("create");
      const deleted = await run("delete");

      expect(created.results.items).toEqual([expect.objectContaining({ rawName: name, outcome: "created" })]);
      expect(deleted.results.items).toEqual([expect.objectContaining({ rawName: name, outcome: "deleted" })]);
      const seeded = new Set(seed.seededIds);
      expect(writes([...created.requests, ...deleted.requests]).filter((request) => request.path.split(/[/()']+/).some((segment) => seeded.has(segment)))).toEqual([]);
      expect((await readFakeTenantState(statePath))!.objects).toEqual(seed.objects);
    });
  });

  describe("write gate", () => {
    it("refuses every request other than GET until it opens, and for the whole run when writes are not allowed", async () => {
      const inner = vi.fn(async () => new Response("{}"));
      const readWrite = createFetchGate(inner as unknown as typeof fetch, true);
      const readOnly = createFetchGate(inner as unknown as typeof fetch, false);

      await expect(readWrite.fetch("https://graph.microsoft.com/beta/groups", { method: "POST" })).rejects.toThrow(/tenant guard has not passed/);
      await expect(readWrite.fetch(new Request("https://graph.microsoft.com/beta/groups/1", { method: "DELETE" }))).rejects.toThrow();
      await readWrite.fetch("https://graph.microsoft.com/v1.0/organization?$select=id");
      readWrite.open();
      readOnly.open();
      await readWrite.fetch("https://graph.microsoft.com/beta/groups", { method: "POST" });
      await expect(readOnly.fetch("https://graph.microsoft.com/beta/groups", { method: "PATCH" })).rejects.toThrow(/GET requests only/);

      expect(inner).toHaveBeenCalledTimes(2);
      expect(readWrite.refused).toEqual(["POST https://graph.microsoft.com/beta/groups", "DELETE https://graph.microsoft.com/beta/groups/1"]);
      expect(readOnly.refused).toEqual(["PATCH https://graph.microsoft.com/beta/groups"]);
    });
  });

  describe("command line", () => {
    it("parses the build contract flags", () => {
      expect(parseSmokeArgs(["--mode", "offline", "--slice", "apps", "--phase", "delete-plan", "--out", "x", "--prefix", "[smoke-x] ", "--state", "s.json"])).toEqual({
        mode: "offline",
        slice: "apps",
        phase: "delete-plan",
        out: "x",
        prefix: "[smoke-x] ",
        state: "s.json",
      });
    });

    it.each([
      [["--mode", "online", "--slice", "core", "--phase", "create", "--out", "x"]],
      [["--mode", "offline", "--slice", "core", "--phase", "create"]],
      [["--mode", "offline", "--slice", "core", "--phase", "create", "--out", "x", "--categories", "groups"]],
      [["--mode", "offline", "--slice", "core", "--phase", "create", "--out", "x", "extra"]],
    ])("exits 1 for %j", async (argv) => {
      expect(await main(argv)).toBe(1);
    });
  });
});
