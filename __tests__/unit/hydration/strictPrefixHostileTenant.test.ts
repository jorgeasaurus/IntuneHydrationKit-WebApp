// @vitest-environment node
/**
 * A strict prefix run against a tenant that already holds kit objects, bare objects with the
 * same names and hand-made look-alikes. The engine, the template loader (with the shipped
 * templates read from public/), GraphClient (with a token provider) and the delete resolver
 * run for real. Only Graph is an in-memory fake that records every request.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGraphClient } from "@/lib/graph/client";
import { executeTasks } from "@/lib/hydration/engine";
import { detectCISPolicyType } from "@/lib/hydration/policyDetection";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, getAllTemplateCacheKeys } from "@/lib/templates/loader";
import { installPublicFileFetch } from "@/lib/templates/serverCatalog";
import { HYDRATION_MARKER, IMPORT_PREFIX, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import type { CategorySelections, HydrationTask, OperationMode, TaskCategory } from "@/types/hydration";
import { createFakeGraphTenant, type FakeGraphTenant, type RecordedRequest, type TenantObject } from "@/scripts/smoke/fakeGraph";

const SMOKE = "[smokeweb] ";
const MARKED = `Seeded - ${HYDRATION_MARKER}`;

const CATEGORIES: TaskCategory[] = [
  "groups",
  "filters",
  "compliance",
  "appProtection",
  "conditionalAccess",
  "enrollment",
  "notification",
  "baseline",
  "cisBaseline",
];

/** Unprefixed names of the selected templates, per category. */
const NAMES = {
  groups: ["Intune - Windows Devices", "Intune - Assignment Ring Pilot Users", "Windows Autopilot device preparation"],
  filters: ["Windows - Dell Devices"],
  compliance: ["Windows Custom Compliance", "Windows Compliance Policy", "Linux Compliance"],
  appProtection: ["iOS App Protection", "Android App Protection Policy"],
  conditionalAccess: ["Block legacy authentication"],
  enrollment: [
    "Default Autopilot Deployment Profile",
    "Intune Default Enrollment Status Page",
    "Windows Autopilot device preparation - User Driven",
  ],
  notification: ["First Alert"],
} as const;
function readPublicJson(relativePath: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path.join(process.cwd(), "public", relativePath), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}

/** The first Settings Catalog template of a manifest, so a template sync does not break the test. */
function firstSettingsCatalogTemplate(folder: string, isSettingsCatalog: (policy: Record<string, unknown>, file: { path: string }) => boolean) {
  const { files } = readPublicJson(`${folder}/manifest.json`) as { files: Array<{ path: string; displayName: string }> };
  for (const file of files) {
    const policy = readPublicJson(`${folder}/${file.path}`);
    if (policy && isSettingsCatalog(policy, file)) {
      return { path: file.path, name: String(policy.name || policy.displayName || file.displayName) };
    }
  }
  throw new Error(`No Settings Catalog template in ${folder}`);
}

const OIB = firstSettingsCatalogTemplate("IntuneTemplates/OpenIntuneBaseline", (_policy, file) =>
  file.path.startsWith("WINDOWS/") && file.path.includes("/SettingsCatalog/")
);
const CIS = firstSettingsCatalogTemplate("CISIntuneBaselines", (policy) => detectCISPolicyType(policy) === "SettingsCatalog");
const SCRIPT_NAME = "Windows Custom Compliance Script";
const CREATE_TASK_COUNT = Object.values(NAMES).flat().length + 2;
/** The names that a strict create sends: each template name with the prefix, and the compliance script. */
const SMOKE_NAMES = [...Object.values(NAMES).flat(), OIB.name, CIS.name, SCRIPT_NAME].map((name) => `[smokeweb] ${name}`);

const PATHS = {
  groups: "/groups",
  filters: "/deviceManagement/assignmentFilters",
  v1Compliance: "/deviceManagement/deviceCompliancePolicies",
  v2Compliance: "/deviceManagement/compliancePolicies",
  scripts: "/deviceManagement/deviceComplianceScripts",
  settingsCatalog: "/deviceManagement/configurationPolicies",
  ios: "/deviceAppManagement/iosManagedAppProtections",
  android: "/deviceAppManagement/androidManagedAppProtections",
  conditionalAccess: "/identity/conditionalAccess/policies",
  autopilot: "/deviceManagement/windowsAutopilotDeploymentProfiles",
  enrollmentConfigurations: "/deviceManagement/deviceEnrollmentConfigurations",
  notifications: "/deviceManagement/notificationMessageTemplates",
};

function selections(prefix: string): CategorySelections {
  const byName = (names: readonly string[]) => ({ selectedItems: names.map((name) => `${prefix}${name}`) });
  return {
    groups: byName(NAMES.groups),
    filters: byName(NAMES.filters),
    compliance: byName(NAMES.compliance),
    appProtection: byName(NAMES.appProtection),
    conditionalAccess: byName(NAMES.conditionalAccess),
    enrollment: byName(NAMES.enrollment),
    notification: byName(NAMES.notification),
    baseline: { platforms: [], selectedPolicies: [OIB.path], excludedPolicies: [] },
    cisBaseline: { selectedItems: [CIS.path] },
  };
}

/**
 * `[IHD] X` with the marker, `X` with the marker, and `X` without it. Then, with the marker, two
 * names that only a case-insensitive or punctuation-tolerant match would take for the smoke name.
 */
function lookAlikes(name: string, nameKey: "displayName" | "name" = "displayName", extra: Record<string, unknown> = {}) {
  return [
    { ...extra, [nameKey]: `${IMPORT_PREFIX}${name}`, description: MARKED },
    { ...extra, [nameKey]: name, description: MARKED },
    { ...extra, [nameKey]: name, description: "Made by hand" },
    { ...extra, [nameKey]: `[SMOKEWEB] ${name}`, description: MARKED },
    { ...extra, [nameKey]: ` ${SMOKE}${name}`, description: MARKED },
  ];
}

/**
 * The tenant of the module's M4 tests, plus "Intune - " / "Entra - " groups, bare compliance
 * scripts and names that differ from the smoke names only in case or by a leading space.
 */
function seedHostileTenant(fake: FakeGraphTenant): void {
  fake.seed(PATHS.groups, [
    ...NAMES.groups.flatMap((name) => lookAlikes(name)),
    { displayName: "Entra - All Users", description: MARKED },
  ]);
  fake.seed(PATHS.filters, NAMES.filters.flatMap((name) => lookAlikes(name)));
  fake.seed(PATHS.v1Compliance, [
    ...lookAlikes("Windows Custom Compliance", "displayName", { "@odata.type": "#microsoft.graph.windows10CompliancePolicy" }),
    ...lookAlikes("Windows Compliance Policy", "displayName", { "@odata.type": "#microsoft.graph.windows10CompliancePolicy" }),
  ]);
  fake.seed(PATHS.v2Compliance, lookAlikes("Linux Compliance", "name", { technologies: "linuxMdm" }));
  fake.seed(PATHS.scripts, [
    { displayName: SCRIPT_NAME, description: "Made by hand" },
    { displayName: SCRIPT_NAME, description: MARKED },
    { displayName: `${IMPORT_PREFIX}${SCRIPT_NAME}`, description: MARKED },
    { displayName: `[SMOKEWEB] ${SCRIPT_NAME}`, description: MARKED },
  ]);
  fake.seed(PATHS.ios, lookAlikes("iOS App Protection"));
  fake.seed(PATHS.android, lookAlikes("Android App Protection Policy"));
  fake.seed(PATHS.conditionalAccess, [
    { displayName: "Block legacy authentication", state: "disabled" },
    { displayName: `${IMPORT_PREFIX}Block legacy authentication`, state: "disabled" },
    { displayName: `Block legacy authentication [${HYDRATION_MARKER}]`, state: "disabled" },
    { displayName: "[SMOKEWEB] Block legacy authentication", state: "disabled" },
    { displayName: ` ${SMOKE}Block legacy authentication`, state: "disabled" },
  ]);
  fake.seed(PATHS.autopilot, [
    ...lookAlikes("Default Autopilot Deployment Profile"),
    { displayName: "[IHD] - Default Autopilot Deployment Profile", description: MARKED },
  ]);
  fake.seed(
    PATHS.enrollmentConfigurations,
    lookAlikes("Intune Default Enrollment Status Page", "displayName", {
      "@odata.type": "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration",
    })
  );
  fake.seed(PATHS.settingsCatalog, [
    ...lookAlikes("Windows Autopilot device preparation - User Driven", "name", { technologies: "enrollment" }),
    ...lookAlikes(OIB.name, "name", { technologies: "mdm" }),
    ...lookAlikes(CIS.name, "name", { technologies: "mdm" }),
  ]);
  fake.seed(PATHS.notifications, [
    { displayName: "First Alert" },
    { displayName: `${IMPORT_PREFIX}First Alert` },
    { displayName: "[SMOKEWEB] First Alert" },
    { displayName: ` ${SMOKE}First Alert` },
  ]);
}

interface RunOptions {
  isPreview?: boolean;
  stopOnFirstError?: boolean;
  context?: Partial<ExecutionContext>;
}

function createContext(operationMode: OperationMode, options: RunOptions): ExecutionContext {
  return {
    client: createGraphClient({ getToken: async () => "app-only-token" }),
    tenantId: "00000000-0000-0000-0000-0000000000aa",
    operationMode,
    isPreview: options.isPreview ?? false,
    stopOnFirstError: options.stopOnFirstError ?? false,
    updateExisting: false,
    hasConditionalAccessLicense: true,
    hasPremiumP2License: false,
    hasWindowsDriverUpdateLicense: false,
    ...options.context,
  };
}

/** Run tasks with fake timers, so the engine's waits between batches and tasks take no time. */
async function execute(tasks: HydrationTask[], context: ExecutionContext): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let outcome: { error: unknown } | undefined;
    executeTasks(tasks, context).then(
      () => (outcome = { error: undefined }),
      (error: unknown) => (outcome = { error })
    );
    while (!outcome) await vi.advanceTimersByTimeAsync(1000);
    if (outcome.error) throw outcome.error;
  } finally {
    vi.useRealTimers();
  }
}

async function run(prefix: string, operationMode: OperationMode, options: RunOptions = {}): Promise<HydrationTask[]> {
  const tasks = await buildTaskQueueAsync(CATEGORIES, operationMode, { categorySelections: selections(prefix) });
  await execute(tasks, createContext(operationMode, options));
  return tasks;
}

function nameOf(body: unknown): string | undefined {
  const { displayName, name } = (body ?? {}) as { displayName?: unknown; name?: unknown };
  return typeof displayName === "string" ? displayName : typeof name === "string" ? name : undefined;
}

const isCollectionPath = (request: RecordedRequest) => Object.values(PATHS).includes(request.path);
const writes = (fake: FakeGraphTenant) => fake.requests.filter((request) => request.method !== "GET");
const createRequests = (fake: FakeGraphTenant) =>
  fake.requests.filter((request) => request.method === "POST" && isCollectionPath(request));
const pathIds = (request: RecordedRequest) => request.path.split(/[/()']+/);

/** Requests whose path names a pre-existing object (a read by id, assignments, a write). */
function requestsOnSeeds(fake: FakeGraphTenant, requests = fake.requests): RecordedRequest[] {
  const seeded = fake.seededIds();
  return requests.filter((request) => pathIds(request).some((segment) => seeded.has(segment)));
}

function snapshot(fake: FakeGraphTenant): Record<string, TenantObject[]> {
  return structuredClone(fake.objects);
}

function smokeObjects(fake: FakeGraphTenant): TenantObject[] {
  return Object.values(fake.objects)
    .flat()
    .filter((object) => nameOf(object)?.startsWith(SMOKE));
}

describe("strict import prefix against a hostile tenant", () => {
  let fake: FakeGraphTenant;
  let originalFetch: typeof fetch;
  let uninstallFileFetch: () => void;
  let resetPrefix: (() => void) | undefined;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    fake = createFakeGraphTenant();
    seedHostileTenant(fake);
    originalFetch = globalThis.fetch;
    globalThis.fetch = fake.fetch;
    uninstallFileFetch = installPublicFileFetch();
  });

  afterEach(() => {
    resetPrefix?.();
    resetPrefix = undefined;
    uninstallFileFetch();
    globalThis.fetch = originalFetch;
    for (const key of getAllTemplateCacheKeys()) clearCategoryCache(key.replace("intune-hydration-templates-", ""));
    expect(fake.unhandled).toEqual([]);
    vi.restoreAllMocks();
  });

  describe("control: the default prefix shows today's behaviour on the same tenant", () => {
    it("skips every template because of pre-existing objects", async () => {
      const tasks = await run(IMPORT_PREFIX, "create");

      expect(tasks).toHaveLength(CREATE_TASK_COUNT);
      for (const task of tasks) {
        expect(task, task.itemName).toMatchObject({ status: "skipped", skipKind: "noOp" });
      }
      expect(createRequests(fake)).toEqual([]);
      // An existing kit policy without a device group gets a warning, and the run does not write to it.
      expect(writes(fake)).toEqual([]);
      expect(tasks.filter((task) => task.warning).map((task) => task.itemName)).toEqual([
        `${IMPORT_PREFIX}Windows Autopilot device preparation - User Driven`,
      ]);
    });

    it("deletes pre-existing kit objects in every category", async () => {
      const tasks = await run(IMPORT_PREFIX, "delete");

      const seededDeletes = requestsOnSeeds(fake).filter((request) => request.method === "DELETE");
      const deletedPaths = new Set(seededDeletes.map((request) => request.path.slice(0, request.path.lastIndexOf("/"))));
      for (const path of [
        PATHS.groups,
        PATHS.filters,
        PATHS.v1Compliance,
        PATHS.v2Compliance,
        PATHS.ios,
        PATHS.android,
        PATHS.conditionalAccess,
        PATHS.autopilot,
        PATHS.enrollmentConfigurations,
        PATHS.settingsCatalog,
        PATHS.notifications,
      ]) {
        expect(deletedPaths, path).toContain(path);
      }
      expect(tasks.filter((task) => task.status === "success")).toHaveLength(CREATE_TASK_COUNT);
    });

    it("reuses a bare compliance script without a marker", async () => {
      fake.objects[PATHS.v1Compliance].length = 0;
      const [bareScript] = fake.objects[PATHS.scripts];

      const tasks = await run(IMPORT_PREFIX, "create");

      expect(tasks.find((task) => task.itemName === `${IMPORT_PREFIX}Windows Custom Compliance`)?.status).toBe("success");
      const policyCreate = createRequests(fake).find((request) => nameOf(request.body) === `${IMPORT_PREFIX}Windows Custom Compliance`);
      expect(policyCreate?.body).toMatchObject({ deviceCompliancePolicyScript: { deviceComplianceScriptId: bareScript.id } });
      expect(createRequests(fake).filter((request) => request.path === PATHS.scripts)).toEqual([]);
    });
  });

  describe.each([
    { path: "batch create and parallel delete", stopOnFirstError: false },
    { path: "sequential executors", stopOnFirstError: true },
  ])("strict [smokeweb] prefix, $path", ({ stopOnFirstError }) => {
    beforeEach(() => {
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });
    });

    it("creates every template with the prefix and does not touch a pre-existing object", async () => {
      const seed = snapshot(fake);

      const tasks = await run(SMOKE, "create", { stopOnFirstError });

      expect(tasks).toHaveLength(CREATE_TASK_COUNT);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const creates = createRequests(fake);
      expect(creates.map((request) => nameOf(request.body)).toSorted()).toEqual(SMOKE_NAMES.toSorted());
      expect(requestsOnSeeds(fake)).toEqual([]);
      expect(writes(fake).filter((request) => request.method === "PATCH" || request.method === "DELETE")).toEqual([]);
      for (const [path, objects] of Object.entries(seed)) {
        expect(fake.objects[path].slice(0, objects.length), path).toEqual(objects);
      }

      // The policy is linked to the group of this run, not to a group with a similar name.
      const group = fake.objects[PATHS.groups].find((object) => object.displayName === `${SMOKE}Windows Autopilot device preparation`);
      const policy = fake.objects[PATHS.settingsCatalog].find((object) => object.name === `${SMOKE}Windows Autopilot device preparation - User Driven`);
      expect(group?.id).toMatch(/^new-/);
      expect(policy?.deviceGroupId).toBe(group?.id);

      // The compliance script is new, prefixed and marked; the policy uses it, not a bare script.
      const scriptCreate = creates.find((request) => request.path === PATHS.scripts);
      expect(scriptCreate?.body).toMatchObject({ displayName: `${SMOKE}${SCRIPT_NAME}` });
      expect((scriptCreate?.body as { description: string }).description).toContain(HYDRATION_MARKER);
      const script = fake.objects[PATHS.scripts].find((object) => object.displayName === `${SMOKE}${SCRIPT_NAME}`);
      const policyCreate = creates.find((request) => nameOf(request.body) === `${SMOKE}Windows Custom Compliance`);
      expect(policyCreate?.body).toMatchObject({ deviceCompliancePolicyScript: { deviceComplianceScriptId: script?.id } });
    });

    it("previews a create with GET requests only and plans every template", async () => {
      const tasks = await run(SMOKE, "create", { stopOnFirstError, isPreview: true });

      expect(fake.requests.filter((request) => request.method !== "GET")).toEqual([]);
      expect(requestsOnSeeds(fake)).toEqual([]);
      expect(tasks).toHaveLength(CREATE_TASK_COUNT);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
    });

    it("finds its own objects on the next create", async () => {
      await run(SMOKE, "create", { stopOnFirstError });
      const requestCount = fake.requests.length;

      const tasks = await run(SMOKE, "create", { stopOnFirstError });

      for (const task of tasks) {
        expect(task, task.itemName).toMatchObject({ status: "skipped", skipKind: "noOp" });
      }
      expect(writes({ ...fake, requests: fake.requests.slice(requestCount) })).toEqual([]);
    });

    it("plans only its own objects in a preview delete and sends no write", async () => {
      await run(SMOKE, "create", { stopOnFirstError });
      const createdIds = new Set(smokeObjects(fake).map((object) => object.id));
      const requestCount = fake.requests.length;

      const tasks = await run(SMOKE, "delete", { stopOnFirstError, isPreview: true });

      const deleteRequests = fake.requests.slice(requestCount);
      expect(deleteRequests.filter((request) => request.method !== "GET")).toEqual([]);
      expect(requestsOnSeeds(fake, deleteRequests)).toEqual([]);
      expect(tasks).toHaveLength(CREATE_TASK_COUNT + 1);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      // Each planned object was read again by id before the plan; every one is a smoke object.
      const readIds = new Set(deleteRequests.flatMap(pathIds).filter((segment) => segment.startsWith("new-")));
      for (const id of readIds) expect(createdIds).toContain(id);
      const complianceTasks = tasks.filter((task) => task.category === "compliance");
      expect(complianceTasks.at(-1)?.itemName).toBe(`${SMOKE}${SCRIPT_NAME}`);
    });

    it("deletes only its own objects, the compliance script after the policies", async () => {
      const seed = snapshot(fake);
      await run(SMOKE, "create", { stopOnFirstError });
      const created = smokeObjects(fake);
      const requestCount = fake.requests.length;

      const tasks = await run(SMOKE, "delete", { stopOnFirstError });

      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const deleteRequests = fake.requests.slice(requestCount);
      expect(requestsOnSeeds(fake, deleteRequests)).toEqual([]);
      const deletedIds = deleteRequests.filter((request) => request.method === "DELETE").map((request) => request.path.split("/").pop());
      expect(deletedIds.toSorted()).toEqual(created.map((object) => object.id).toSorted());
      expect(fake.objects).toEqual(seed);

      // The script task looks for the script only after the policy that uses it is deleted.
      const policyId = created.find((object) => object.displayName === `${SMOKE}Windows Custom Compliance`)?.id;
      const policyDelete = deleteRequests.findIndex((request) => request.method === "DELETE" && request.path.endsWith(`/${policyId}`));
      const scriptRead = deleteRequests.findIndex((request) => request.method === "GET" && request.path === PATHS.scripts);
      expect(policyDelete).toBeGreaterThan(-1);
      expect(scriptRead).toBeGreaterThan(policyDelete);
    });
  });

  describe("strict compliance script", () => {
    beforeEach(() => {
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });
    });

    it("is a blocked skip, not a failure, when a policy still uses it", async () => {
      await run(SMOKE, "create");
      const script = smokeObjects(fake).find((object) => object.displayName === `${SMOKE}${SCRIPT_NAME}`);
      // A smoke policy that is not in the template set still uses the script.
      fake.seed(PATHS.v1Compliance, [
        { displayName: `${SMOKE}Other`, description: MARKED, deviceCompliancePolicyScript: { deviceComplianceScriptId: script?.id } },
      ]);

      const tasks = await run(SMOKE, "delete");

      const scriptTask = tasks.find((task) => task.itemName === `${SMOKE}${SCRIPT_NAME}`);
      expect(scriptTask).toMatchObject({ status: "skipped", skipKind: "blocked", errorStatus: 400 });
      expect(fake.objects[PATHS.scripts].some((object) => object.id === script?.id)).toBe(true);
      expect(tasks.filter((task) => task !== scriptTask).every((task) => task.status === "success")).toBe(true);
    });

    it("deletes the marked script even when an unmarked one with the same name is listed first", async () => {
      const [unmarked] = fake.seed(PATHS.scripts, [{ displayName: `${SMOKE}${SCRIPT_NAME}`, description: "Made by hand" }]);
      const [marked] = fake.seed(PATHS.scripts, [{ displayName: `${SMOKE}${SCRIPT_NAME}`, description: MARKED }]);

      await run(SMOKE, "delete");

      const deleted = fake.requests.filter((request) => request.method === "DELETE").map((request) => request.path.split("/").pop());
      expect(deleted).toContain(marked.id);
      expect(deleted).not.toContain(unmarked.id);
    });

    it("is reused on create only when it has the prefix and the marker", async () => {
      const [unmarked] = fake.seed(PATHS.scripts, [{ displayName: `${SMOKE}${SCRIPT_NAME}`, description: "Made by hand" }]);
      const [marked] = fake.seed(PATHS.scripts, [{ displayName: `${SMOKE}${SCRIPT_NAME}`, description: MARKED }]);

      await run(SMOKE, "create");

      const policyCreate = createRequests(fake).find((request) => nameOf(request.body) === `${SMOKE}Windows Custom Compliance`);
      expect(policyCreate?.body).toMatchObject({ deviceCompliancePolicyScript: { deviceComplianceScriptId: marked.id } });
      expect(unmarked.id).not.toBe(marked.id);
      expect(createRequests(fake).filter((request) => request.path === PATHS.scripts)).toEqual([]);
    });
  });

  it.each(["create", "delete"] as const)("gives every %s task of the whole catalog the prefix", async (operationMode) => {
    resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });

    const tasks = await buildTaskQueueAsync(CATEGORIES, operationMode);

    expect(tasks.length).toBeGreaterThan(800);
    expect(tasks.filter((task) => !task.itemName.startsWith(SMOKE)).map((task) => task.itemName)).toEqual([]);
    expect(fake.requests).toEqual([]);
  });

  describe("prefix mismatch between the queue, the context and the configuration", () => {
    it("fails before any request when the context expects another prefix", async () => {
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });
      const tasks = await buildTaskQueueAsync(CATEGORIES, "create", { categorySelections: selections(SMOKE) });

      await expect(
        executeTasks(tasks, createContext("create", { context: { importPrefix: IMPORT_PREFIX } }))
      ).rejects.toThrow(/import prefix "\[smokeweb\] "/);
      await expect(
        executeTasks(tasks, createContext("create", { context: { importPrefix: SMOKE, strictPrefix: false } }))
      ).rejects.toThrow(/strict: true/);
      expect(fake.requests).toEqual([]);
      expect(tasks.every((task) => task.status === "pending")).toBe(true);
    });

    it("runs when the context matches the configuration", async () => {
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });
      const tasks = await buildTaskQueueAsync(["filters"], "create", { categorySelections: selections(SMOKE) });

      await execute(tasks, createContext("create", { context: { importPrefix: SMOKE, strictPrefix: true } }));

      expect(tasks.map((task) => task.status)).toEqual(["success"]);
    });

    it("fails before any request when the queue was built with the default prefix", async () => {
      const tasks = await buildTaskQueueAsync(CATEGORIES, "delete", { categorySelections: selections(IMPORT_PREFIX) });
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });

      await expect(executeTasks(tasks, createContext("delete", {}))).rejects.toThrow(
        /do not have the run prefix "\[smokeweb\] ", for example "\[IHD\] /
      );
      expect(fake.requests).toEqual([]);
    });

    it("loads templates again with the new prefix, so the queue never has names of another prefix", async () => {
      const defaultTasks = await buildTaskQueueAsync(["filters"], "create", { categorySelections: selections(IMPORT_PREFIX) });
      resetPrefix = configureImportPrefix({ prefix: SMOKE, strict: true });

      const strictTasks = await buildTaskQueueAsync(["filters"], "create", { categorySelections: selections(SMOKE) });

      expect(defaultTasks.map((task) => task.itemName)).toEqual([`${IMPORT_PREFIX}Windows - Dell Devices`]);
      expect(strictTasks.map((task) => task.itemName)).toEqual([`${SMOKE}Windows - Dell Devices`]);
    });
  });
});
