// @vitest-environment node
/**
 * Win32 apps in a strict prefix run against a tenant that already holds kit apps under every
 * name the default rule knows, bare and legacy apps, and look-alikes of the smoke names. The
 * engine, the Win32 executor, the package reader and builders (with the shipped files read from
 * public/), GraphClient with a token provider, and the /api/win32-upload route handler called
 * in-process all run for real. Only Graph and Azure Blob storage are an in-memory fake.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OUTCOME_UNKNOWN_NOT_FOUND, createGraphClient } from "@/lib/graph/client";
import { configureWin32UploadRelay } from "@/lib/graph/win32Apps";
import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, getAllTemplateCacheKeys } from "@/lib/templates/loader";
import { installPublicFileFetch } from "@/lib/templates/serverCatalog";
import { HYDRATION_MARKER, configureImportPrefix, getImportSuffix } from "@/lib/utils/hydrationMarker";
import { readIntuneWinPackage } from "@/lib/win32/intuneWinPackage";
import { inProcessWin32UploadRelay } from "@/scripts/smoke/win32UploadRelay";
import {
  AUTOPILOT_BRANDING_WIN32_APP,
  GOOGLE_CHROME_WIN32_APP,
  SEVEN_ZIP_WIN32_APP,
  WINGET_CATALOG_WIN32_APPS,
  getWin32AppTemplates,
  type Win32AppTemplate,
} from "@/templates/win32Apps";
import type { HydrationTask, OperationMode, Win32AppsSelection } from "@/types/hydration";
import { createFakeGraphTenant, type FakeGraphTenant, type RecordedRequest } from "@/scripts/smoke/fakeGraph";
import { JsdomDOMParser } from "@/scripts/smoke/domParser";

const SMOKE = "[smokeweb] ";
const SUFFIX = " - [smokeweb]";
const DEFAULT_SUFFIX = " - [IHD]";
const APPS = "/deviceAppManagement/mobileApps";
const WIN32 = "#microsoft.graph.win32LobApp";
const TOKEN = "app-only-token";
const MARKED = `Seeded - ${HYDRATION_MARKER}`;

const OPT_IN_APP = WINGET_CATALOG_WIN32_APPS[0];
const SEEDED_TEMPLATES = [SEVEN_ZIP_WIN32_APP, AUTOPILOT_BRANDING_WIN32_APP, OPT_IN_APP];
const baseName = (template: Win32AppTemplate) => template.displayName.slice(0, -DEFAULT_SUFFIX.length);
/** The 4 starter apps, Autopilot Branding and the 15 opt-in WinGet apps. */
const ALL_BASE_NAMES = getWin32AppTemplates().map(baseName);

/**
 * Kit-owned apps (hydration marker and kit note) under each name the default rule matches, a
 * bare name with the marker only, and owned-looking apps whose names differ from the smoke
 * name in case, in shape (prefix) or by a trailing space.
 */
function hostileApps(template: Win32AppTemplate): Array<Record<string, unknown>> {
  const base = baseName(template);
  const app = (displayName: string, notes = template.notes) => ({ "@odata.type": WIN32, displayName, description: MARKED, notes });
  return [
    app(`${base} - [IHD]`),
    app(`[IHD] ${base}`),
    app(base),
    app(`${base.toUpperCase()} - [ihd]`),
    app(base, "Made by hand"),
    app(`${base} - [SMOKEWEB]`),
    app(`${SMOKE}${base}`),
    app(`${base}${SUFFIX} `),
  ];
}

/** The 7-Zip app of an older kit version: no kit note, known by its exact properties. */
const LEGACY_SEVEN_ZIP = { "@odata.type": WIN32, displayName: `7-Zip${DEFAULT_SUFFIX}`, ...SEVEN_ZIP_WIN32_APP.legacyOwnership };

function seedHostileTenant(fake: FakeGraphTenant): { legacyId: string } {
  fake.seed(APPS, SEEDED_TEMPLATES.flatMap(hostileApps));
  const [legacy] = fake.seed(APPS, [LEGACY_SEVEN_ZIP]);
  return { legacyId: legacy.id };
}

/** Run tasks with fake timers, so the engine's waits between tasks and the executor's polls take no time. */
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

function createContext(operationMode: OperationMode, isPreview: boolean): ExecutionContext {
  return {
    client: createGraphClient({ getToken: async () => TOKEN }),
    tenantId: "00000000-0000-0000-0000-0000000000aa",
    operationMode,
    isPreview,
    stopOnFirstError: false,
    updateExisting: false,
  };
}

async function run(
  operationMode: OperationMode,
  options: { isPreview?: boolean; baseNames?: readonly string[]; selection?: Partial<Win32AppsSelection> } = {}
): Promise<HydrationTask[]> {
  const selectedItems = (options.baseNames ?? ALL_BASE_NAMES).map((name) => `${name}${getImportSuffix()}`);
  const tasks = await buildTaskQueueAsync(["win32Apps"], operationMode, {
    categorySelections: { win32Apps: { selectedItems, ...options.selection } },
  });
  await execute(tasks, createContext(operationMode, options.isPreview ?? false));
  return tasks;
}

const appIdOf = (request: RecordedRequest) => new RegExp(`^${APPS}/([^/]+)`).exec(request.path)?.[1];
const graphRequests = (fake: FakeGraphTenant) => fake.requests.filter((request) => request.version !== "azure");
const writes = (requests: RecordedRequest[]) => requests.filter((request) => request.method !== "GET");
const appPosts = (fake: FakeGraphTenant) => fake.requests.filter((request) => request.method === "POST" && request.path === APPS);
const postedName = (request: RecordedRequest) => (request.body as { displayName: string }).displayName;

/** Requests whose path names a pre-existing app (a read by id, its assignments, its content, a write). */
function requestsOnSeeds(fake: FakeGraphTenant, requests = fake.requests): RecordedRequest[] {
  const seeded = fake.seededIds();
  return requests.filter((request) => request.path.split("/").some((segment) => seeded.has(segment)));
}

const createdApps = (fake: FakeGraphTenant) => fake.objects[APPS].filter((app) => !fake.seededIds().has(app.id));

const CONTENT_FILES = /^\/deviceAppManagement\/mobileApps\/[^/]+\/microsoft\.graph\.win32LobApp\/contentVersions\/[^/]+\/files$/;

interface LostCreate {
  /** The create collection, for example APPS. */
  isTarget: (path: string) => boolean;
  /** True: the fake makes the object before the response is lost. */
  apply: boolean;
  /** Runs when the POST arrives, for example to add apps. */
  onPost?: () => void;
}

/**
 * Answer the first POST of each rule with a 500, the way Graph answers a create whose response
 * was lost. The fake cannot list content files, so this lists the files posted through here.
 */
function loseCreateResponses(rules: LostCreate[]): void {
  const inner = globalThis.fetch;
  const pending = [...rules];
  const files = new Map<string, Array<{ id: string; name: string }>>();
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const path = /^https:\/\/graph\.microsoft\.com\/beta(\/[^?]*)/.exec(url)?.[1];
    if (method === "GET" && path && CONTENT_FILES.test(path)) return Response.json({ value: files.get(path) ?? [] });
    const rule = method === "POST" && path ? pending.find((candidate) => candidate.isTarget(path)) : undefined;
    if (!rule || !path) return inner(input, init);
    pending.splice(pending.indexOf(rule), 1);
    rule.onPost?.();
    if (rule.apply) {
      const { id } = (await (await inner(input, init)).json()) as { id: string };
      if (CONTENT_FILES.test(path)) files.set(path, [{ id, name: JSON.parse(String(init?.body)).name }]);
    }
    return Response.json({ error: { code: "InternalServerError", message: "Failed" } }, { status: 500 });
  }) as typeof fetch;
}

describe("Win32 apps: strict import prefix against a hostile tenant", () => {
  let fake: FakeGraphTenant;
  let seedSnapshot: unknown;
  let legacyId: string;
  let originalFetch: typeof fetch;
  let resets: Array<() => void> = [];

  // Outside a browser the runner supplies DOMParser; this test uses the one of jsdom.
  beforeAll(() => {
    Object.assign(globalThis, { DOMParser: JsdomDOMParser });
  });

  afterAll(() => {
    Reflect.deleteProperty(globalThis, "DOMParser");
  });

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    // Node 25 and later have a process-wide sessionStorage; the recent-app hint must not carry over.
    globalThis.sessionStorage?.clear();
    fake = createFakeGraphTenant();
    ({ legacyId } = seedHostileTenant(fake));
    seedSnapshot = structuredClone(fake.objects[APPS]);
    originalFetch = globalThis.fetch;
    globalThis.fetch = fake.fetch;
    resets = [installPublicFileFetch(), configureWin32UploadRelay(inProcessWin32UploadRelay)];
  });

  afterEach(() => {
    for (const reset of resets.toReversed()) reset();
    globalThis.fetch = originalFetch;
    for (const key of getAllTemplateCacheKeys()) clearCategoryCache(key.replace("intune-hydration-templates-", ""));
    expect(fake.unhandled).toEqual([]);
    vi.restoreAllMocks();
  });

  describe("control: the default prefix shows today's behaviour on the same tenant", () => {
    const seededNames = SEEDED_TEMPLATES.map(baseName);

    it("skips each app as already there because of a pre-existing app", async () => {
      const tasks = await run("create", { baseNames: seededNames });

      expect(tasks.map((task) => task.itemName)).toEqual(SEEDED_TEMPLATES.map((template) => template.displayName));
      for (const task of tasks) expect(task, task.itemName).toMatchObject({ status: "skipped", skipKind: "noOp" });
      expect(appPosts(fake)).toEqual([]);
    });

    it("deletes the kit-owned [IHD] variants and the legacy app", async () => {
      const tasks = await run("delete", { baseNames: seededNames });

      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const deleted = new Set(writes(fake.requests).filter((request) => request.method === "DELETE").map(appIdOf));
      const deletedNames = (seedSnapshot as Array<{ id: string; displayName: string }>)
        .filter((app) => deleted.has(app.id))
        .map((app) => app.displayName);
      expect(deleted).toContain(legacyId);
      for (const base of seededNames) {
        expect(deletedNames).toEqual(expect.arrayContaining([`${base} - [IHD]`, `[IHD] ${base}`, base, `${base.toUpperCase()} - [ihd]`]));
      }
    });

    it("ignores an app of another type that has the kit name and markers", async () => {
      const chrome = GOOGLE_CHROME_WIN32_APP;
      const [other] = fake.seed(APPS, [
        { "@odata.type": "#microsoft.graph.winGetApp", displayName: chrome.displayName, description: MARKED, notes: chrome.notes },
      ]);

      const [created] = await run("create", { baseNames: [baseName(chrome)] });
      globalThis.sessionStorage?.clear();
      const [deleted] = await run("delete", { baseNames: [baseName(chrome)] });

      expect(created, created.error).toMatchObject({ status: "success" });
      expect(appPosts(fake).map(postedName)).toEqual([chrome.displayName]);
      expect(deleted, deleted.error).toMatchObject({ status: "success" });
      expect(fake.requests.filter((request) => request.method === "DELETE").map(appIdOf)).not.toContain(other.id);
      expect(fake.objects[APPS]).toContainEqual(other);
    });
  });

  describe("strict [smokeweb] prefix", () => {
    beforeEach(() => {
      resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
    });

    it("names every task and app \"X - [smokeweb]\" and uploads through the relay to the apps it created only", async () => {
      const tasks = await run("create");

      expect(tasks.map((task) => task.itemName)).toEqual(ALL_BASE_NAMES.map((name) => `${name}${SUFFIX}`));
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      expect(appPosts(fake).map(postedName)).toEqual(ALL_BASE_NAMES.map((name) => `${name}${SUFFIX}`));
      // The icons of the starter apps come from public/ through the file-backed fetch.
      const iconTemplates = getWin32AppTemplates().filter((template) => template.iconUrl);
      expect(iconTemplates).toHaveLength(4);
      for (const template of iconTemplates) {
        const post = appPosts(fake).find((request) => postedName(request) === template.displayName);
        const icon = readFileSync(path.join(process.cwd(), "public", template.iconUrl!)).toString("base64");
        expect(post?.body, template.displayName).toMatchObject({ largeIcon: { value: icon } });
      }

      // Not one request names a pre-existing app, and the tenant still holds each of them unchanged.
      expect(requestsOnSeeds(fake)).toEqual([]);
      expect(fake.objects[APPS].slice(0, fake.seededIds().size)).toEqual(seedSnapshot);

      // Content versions, files, commit, the PATCH and every other write go to an app this run created.
      const created = createdApps(fake);
      const createdIds = new Set(created.map((app) => app.id));
      expect(created).toHaveLength(ALL_BASE_NAMES.length);
      for (const request of writes(graphRequests(fake)).filter((request) => request.path !== APPS)) {
        expect(createdIds, `${request.method} ${request.path}`).toContain(appIdOf(request));
      }
      for (const app of created) {
        const contentFile = [...fake.contentFiles.values()].find((file) => file.appId === app.id);
        expect(contentFile?.uploadState, app.displayName as string).toBe("commitFileSuccess");
        expect(app.committedContentVersion, app.displayName as string).toEqual(expect.any(String));
      }

      // The relay ran: it confirmed each target with Graph using the run's token and wrote the blocks.
      const relayChecks = fake.requests.filter((request) => request.url.includes("$select=azureStorageUri,uploadState,sizeEncrypted"));
      expect(relayChecks).toHaveLength(created.length);
      expect(new Set(relayChecks.map((request) => request.authorization))).toEqual(new Set([`Bearer ${TOKEN}`]));
      expect(fake.requests.filter((request) => request.url.includes("comp=blocklist"))).toHaveLength(created.length);

      // The blob of 7-Zip holds the encrypted content of the shipped package.
      const sevenZip = created.find((app) => app.displayName === `7-Zip${SUFFIX}`);
      const sevenZipFile = [...fake.contentFiles.values()].find((file) => file.appId === sevenZip?.id);
      const shipped = await readIntuneWinPackage(
        new Uint8Array(readFileSync(path.join(process.cwd(), "public/win32-apps/7-zip.intunewin"))).buffer
      );
      expect(fake.blobs.get(new URL(sevenZipFile!.azureStorageUri).pathname)).toEqual(
        new Uint8Array(await shipped.encryptedContent.arrayBuffer())
      );
    });

    it("keeps the run suffix on a customized Autopilot Branding app and a pinned WinGet version", async () => {
      const catalog = JSON.parse(readFileSync(path.join(process.cwd(), "public/winget-versions.json"), "utf8"));
      const pinned: string = catalog.apps.find((app: { templateId: string }) => app.templateId === "7-zip").versions[1].version;

      const tasks = await run("create", {
        baseNames: [baseName(AUTOPILOT_BRANDING_WIN32_APP), "7-Zip"],
        selection: {
          autopilotBranding: { removedApps: ["Clipchamp.Clipchamp"], enabledTasks: ["Hide-ABWidgets"] },
          wingetVersions: { "7-zip": pinned },
        },
      });

      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const bodies = appPosts(fake).map((request) => request.body as Record<string, string>);
      const branding = bodies.find((body) => body.publisher === AUTOPILOT_BRANDING_WIN32_APP.publisher);
      const sevenZip = bodies.find((body) => body.publisher === SEVEN_ZIP_WIN32_APP.publisher);
      expect(branding).toMatchObject({ displayName: `Autopilot Branding (Cleanup)${SUFFIX}` });
      expect(branding?.notes).toContain("customized");
      expect(sevenZip).toMatchObject({ displayName: `7-Zip${SUFFIX}`, appVersion: pinned });
      expect(requestsOnSeeds(fake)).toEqual([]);
    });

    it("previews a create with GET requests only and plans every app", async () => {
      const tasks = await run("create", { isPreview: true });

      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      expect(writes(fake.requests)).toEqual([]);
      expect(requestsOnSeeds(fake)).toEqual([]);
    });

    it("finds its own apps on the next create and sends no write", async () => {
      await run("create");
      const requestCount = fake.requests.length;

      const tasks = await run("create");

      for (const task of tasks) expect(task, task.itemName).toMatchObject({ status: "skipped", skipKind: "noOp" });
      expect(writes(fake.requests.slice(requestCount))).toEqual([]);
    });

    it("finds its own apps on the next create when the isof() list does not show them", async () => {
      fake.staleIsofIndex = true;
      await run("create");
      // A new session: the recent-app hint of the first create is gone.
      globalThis.sessionStorage?.clear();
      const requestCount = fake.requests.length;

      const tasks = await run("create");

      for (const task of tasks) expect(task, task.itemName).toMatchObject({ status: "skipped", skipKind: "noOp" });
      expect(appPosts(fake)).toHaveLength(ALL_BASE_NAMES.length);
      expect(writes(fake.requests.slice(requestCount))).toEqual([]);
    });

    it("deletes the apps it created when the isof() list does not show them", async () => {
      fake.staleIsofIndex = true;
      await run("create");
      const createdIds = createdApps(fake).map((app) => app.id);
      // A new session: the recent-app hint of the create is gone.
      globalThis.sessionStorage?.clear();
      const requestCount = fake.requests.length;

      const tasks = await run("delete");

      const deleteRequests = fake.requests.slice(requestCount);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      expect(requestsOnSeeds(fake, deleteRequests)).toEqual([]);
      const deletedIds = writes(deleteRequests).map((request) => `${request.method} ${appIdOf(request)}`);
      expect(deletedIds.toSorted()).toEqual(createdIds.map((id) => `DELETE ${id}`).toSorted());
      expect(fake.objects[APPS]).toEqual(seedSnapshot);
    });

    it("plans only its own apps in a preview delete and sends no write", async () => {
      await run("create");
      const createdIds = new Set(createdApps(fake).map((app) => app.id));
      const requestCount = fake.requests.length;

      const tasks = await run("delete", { isPreview: true });

      const deleteRequests = fake.requests.slice(requestCount);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      expect(writes(deleteRequests)).toEqual([]);
      expect(requestsOnSeeds(fake, deleteRequests)).toEqual([]);
      const readIds = new Set(deleteRequests.map(appIdOf).filter((id) => id !== undefined));
      expect(readIds).toEqual(createdIds);
    });

    it("deletes only the apps it created", async () => {
      await run("create");
      const createdIds = createdApps(fake).map((app) => app.id);
      const requestCount = fake.requests.length;

      const tasks = await run("delete");

      const deleteRequests = fake.requests.slice(requestCount);
      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      expect(requestsOnSeeds(fake, deleteRequests)).toEqual([]);
      const deletedIds = writes(deleteRequests).map((request) => `${request.method} ${appIdOf(request)}`);
      expect(deletedIds.toSorted()).toEqual(createdIds.map((id) => `DELETE ${id}`).toSorted());
      expect(fake.objects[APPS]).toEqual(seedSnapshot);
    });

    it("finds nothing to delete in a tenant with only the hostile apps", async () => {
      const tasks = await run("delete", { baseNames: SEEDED_TEMPLATES.map(baseName) });

      for (const task of tasks) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "skipped", skipKind: "noOp" });
      expect(writes(fake.requests)).toEqual([]);
      expect(requestsOnSeeds(fake)).toEqual([]);
    });

    it("does not take an app with the smoke name and the legacy fingerprint for its own", async () => {
      const [lookAlike] = fake.seed(APPS, [{ ...LEGACY_SEVEN_ZIP, displayName: `7-Zip${SUFFIX}` }]);

      const [task] = await run("delete", { baseNames: ["7-Zip"] });

      expect(task).toMatchObject({ status: "skipped", skipKind: "blocked" });
      expect(writes(fake.requests)).toEqual([]);
      expect(fake.objects[APPS]).toContainEqual(lookAlike);
    });

    it("sends the cleanup DELETE of each failed upload to an app that it created", async () => {
      // A relay that accepts the request and writes nothing: Intune then fails the commit.
      resets.push(configureWin32UploadRelay(async () => new Response(null, { status: 204 })));

      const [task] = await run("create", { baseNames: ["7-Zip"] });

      expect(task).toMatchObject({ status: "failed" });
      // Each rejected commit fails one app attempt: the app is deleted and created again, up to 3 apps.
      const deletedIds = fake.requests.filter((request) => request.method === "DELETE").map(appIdOf);
      expect(appPosts(fake).map(postedName)).toEqual(Array(3).fill(`7-Zip${SUFFIX}`));
      expect(new Set(deletedIds).size).toBe(3);
      expect(deletedIds.filter((id) => fake.seededIds().has(id!))).toEqual([]);
      expect(requestsOnSeeds(fake)).toEqual([]);
      expect(fake.objects[APPS]).toEqual(seedSnapshot);
    });

    it("finds the app and the content file that it created when their create responses are lost", async () => {
      loseCreateResponses([
        { isTarget: (path) => path === APPS, apply: true },
        { isTarget: (path) => CONTENT_FILES.test(path), apply: true },
      ]);

      const [task] = await run("create", { baseNames: ["7-Zip"] });

      expect(task, task.error).toMatchObject({ status: "success" });
      const [app] = createdApps(fake);
      expect(appPosts(fake).map(postedName)).toEqual([`7-Zip${SUFFIX}`]);
      expect(fake.requests.filter((request) => request.method === "POST" && CONTENT_FILES.test(request.path))).toHaveLength(1);
      expect([...fake.contentFiles.values()].map((file) => [file.appId, file.uploadState])).toEqual([[app.id, "commitFileSuccess"]]);
      expect(app.committedContentVersion).toEqual(expect.any(String));
      expect(requestsOnSeeds(fake)).toEqual([]);
      expect(fake.objects[APPS].slice(0, fake.seededIds().size)).toEqual(seedSnapshot);
    });

    it("takes no other app for its own when its create response is lost", async () => {
      const sevenZip = (displayName: string, notes = SEVEN_ZIP_WIN32_APP.notes) => ({ "@odata.type": WIN32, displayName, description: MARKED, notes });
      loseCreateResponses([
        {
          isTarget: (path) => path === APPS,
          apply: false,
          // Made while the POST runs: a case variant with the kit markers, and the exact name without them.
          onPost: () => fake.seed(APPS, [sevenZip(`7-ZIP${SUFFIX}`), sevenZip(`7-Zip${SUFFIX}`, "Made by hand")]),
        },
      ]);

      const [task] = await run("create", { baseNames: ["7-Zip"] });

      expect(task).toMatchObject({ status: "failed", error: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) });
      // The lost POST never reached the fake, and nothing else was written.
      expect(writes(graphRequests(fake))).toEqual([]);
      expect(requestsOnSeeds(fake)).toEqual([]);
    });

    it.each([
      { category: "win32Apps", itemName: `7-Zip${DEFAULT_SUFFIX}` },
      { category: "win32Apps", itemName: `${SMOKE}7-Zip` },
      { category: "win32Apps", itemName: "7-Zip - [SMOKEWEB]" },
      { category: "filters", itemName: `Windows - Dell Devices${SUFFIX}` },
    ] as const)(
      "fails before any request when a $category task is named $itemName",
      async ({ category, itemName }) => {
        const tasks: HydrationTask[] = [{ id: "task-1", category, operation: "delete", itemName, status: "pending" }];

        await expect(executeTasks(tasks, createContext("delete", false))).rejects.toThrow(/do not have the run prefix/);
        expect(fake.requests).toEqual([]);
      }
    );
  });

  it("restores the default names when the prefix is reset", () => {
    const reset = configureImportPrefix({ prefix: SMOKE, strict: true });
    const strictNames = getWin32AppTemplates().map((template) => template.displayName);
    reset();

    expect(strictNames).toEqual(ALL_BASE_NAMES.map((name) => `${name}${SUFFIX}`));
    expect(getWin32AppTemplates().map((template) => template.displayName)).toEqual(
      ALL_BASE_NAMES.map((name) => `${name}${DEFAULT_SUFFIX}`)
    );
  });
  it("recreates an app after a rejected upload, and delete finds the recreated app", async () => {
    resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
    fake.rejectUploadsPerAppName = 1;

    const [created] = await run("create", { baseNames: ["7-Zip"] });

    expect(created, created.error).toMatchObject({ status: "success", attempts: 2 });
    const posts = appPosts(fake);
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toEqual(posts[0].body);
    const [finalApp] = createdApps(fake);
    expect(createdApps(fake)).toHaveLength(1);
    const deletedIds = writes(fake.requests).filter((request) => request.method === "DELETE").map(appIdOf);
    expect(deletedIds).toHaveLength(1);
    expect(deletedIds).not.toContain(finalApp.id);
    expect(finalApp.committedContentVersion).toEqual(expect.any(String));
    expect(fake.requests.filter((request) => request.method === "DELETE" && request.path.includes("/contentVersions"))).toEqual([]);

    const [deleted] = await run("delete", { baseNames: ["7-Zip"] });

    expect(deleted, deleted.error).toMatchObject({ status: "success" });
    expect(createdApps(fake)).toEqual([]);
    expect(requestsOnSeeds(fake)).toEqual([]);
  });
});
