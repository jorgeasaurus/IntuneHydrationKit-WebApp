// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import {
  buildWindowsUpdateBody,
  executeWindowsUpdateTask,
  findWindowsUpdateTemplate,
} from "@/lib/hydration/taskExecutors/windowsUpdateTask";
import { LICENSE_SKIP_REASONS, getLicenseSkipReason } from "@/lib/hydration/utils";
import { cacheTemplates, clearCategoryCache, fetchWindowsUpdatePolicies, type WindowsUpdateTemplate } from "@/lib/templates/loader";
import { IMPORT_PREFIX, addHydrationMarker, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/windowsFeatureUpdateProfiles";
const QU_ENDPOINT = "/deviceManagement/windowsQualityUpdatePolicies";
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");
const FU_25H2 = `${IMPORT_PREFIX}Windows 11 25H2 Feature Update`;
const FU_26H2 = `${IMPORT_PREFIX}Windows 11 26H2 Feature Update`;
const QU_HOTPATCH = `${IMPORT_PREFIX}Windows Quality Updates - Hotpatch`;
const QU_STANDARD = `${IMPORT_PREFIX}Windows Quality Updates - Standard`;
const QUALITY_FILES = {
  hotpatch: "WindowsUpdates/Windows-Quality-Update-Hotpatch.json",
  standard: "WindowsUpdates/Windows-Quality-Update-Standard.json",
};

function readShipped(relativePath: string): string {
  return readFileSync(path.join(TEMPLATES_DIR, relativePath), "utf8");
}

/** Serves files to the loader as the browser does. `files` replaces the shipped content of a path. */
function serveTemplates(files: Record<string, string> = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const relativePath = decodeURIComponent(url.replace(/^\/IntuneTemplates\//, ""));
    return new Response(Object.hasOwn(files, relativePath) ? files[relativePath] : readShipped(relativePath), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function loadTemplates(): Promise<WindowsUpdateTemplate[]> {
  serveTemplates();
  const templates = await fetchWindowsUpdatePolicies();
  cacheTemplates("windowsUpdates", templates);
  return templates;
}

function findLoaded(templates: WindowsUpdateTemplate[], name: string): WindowsUpdateTemplate {
  const template = templates.find((item) => item.displayName === name);
  if (!template) throw new Error(`No template ${name}`);
  return template;
}

function createTask(itemName: string, operation: HydrationTask["operation"] = "create"): HydrationTask {
  return { id: `windows-update-${itemName}`, category: "windowsUpdates", operation, itemName, status: "pending" };
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn<(endpoint: string, body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: "new-id" })),
    delete: vi.fn().mockResolvedValue(undefined),
    patch: vi.fn(),
    batch: vi.fn().mockResolvedValue({ responses: [] }),
  };
}

function createContext(client = createClient(), overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: client as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedFeatureUpdateProfiles: [],
    cachedQualityUpdatePolicies: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  configureImportPrefix({ prefix: IMPORT_PREFIX, strict: false });
  clearCategoryCache("windowsUpdates");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Windows update templates", () => {
  it("ships the feature update and quality update templates", () => {
    expect(templateCatalog.windowsUpdates).toEqual([
      "WindowsUpdates/Windows-Feature-Update-25H2.json",
      "WindowsUpdates/Windows-Feature-Update-26H2.json",
      QUALITY_FILES.hotpatch,
      QUALITY_FILES.standard,
    ]);
  });

  it("pins Windows 11 25H2 and 26H2 with unassigned feature update profiles", () => {
    for (const [file, version] of [
      ["WindowsUpdates/Windows-Feature-Update-25H2.json", "25H2"],
      ["WindowsUpdates/Windows-Feature-Update-26H2.json", "26H2"],
    ]) {
      const template = JSON.parse(readShipped(file));
      expect(template).toMatchObject({
        "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile",
        displayName: `Windows 11 ${version} Feature Update`,
        featureUpdateVersion: `Windows 11, version ${version}`,
        installFeatureUpdatesOptional: false,
        roleScopeTagIds: ["0"],
      });
      expect(template).not.toHaveProperty("assignments");
    }
  });

  it.each([
    [QUALITY_FILES.hotpatch, "Windows Quality Updates - Hotpatch", true],
    [QUALITY_FILES.standard, "Windows Quality Updates - Standard", false],
  ])("ships %s as an unassigned quality update policy with hotpatchEnabled %s", (file, displayName, hotpatchEnabled) => {
    const template = JSON.parse(readShipped(file));
    expect(template).toMatchObject({
      "@odata.type": "#microsoft.graph.windowsQualityUpdatePolicy",
      displayName,
      hotpatchEnabled,
      roleScopeTagIds: ["0"],
    });
    expect(template).not.toHaveProperty("assignments");
    // Security updates are approved right away and non-security updates after 7 days, monthly and out of band.
    expect(template.approvalSettings).toEqual(
      ["monthly", "outOfBand"].flatMap((cadence) => [
        {
          "@odata.type": "#microsoft.graph.windowsQualityUpdateApprovalSetting",
          windowsQualityUpdateCadence: cadence,
          windowsQualityUpdateCategory: "security",
          approvalMethodType: "automatic",
          deferredDeploymentInDay: 0,
        },
        {
          "@odata.type": "#microsoft.graph.windowsQualityUpdateApprovalSetting",
          windowsQualityUpdateCadence: cadence,
          windowsQualityUpdateCategory: "nonSecurity",
          approvalMethodType: "automatic",
          deferredDeploymentInDay: 7,
        },
      ])
    );
  });

  it("documents the hotpatch device requirements in the hotpatch template", () => {
    const { description } = JSON.parse(readShipped(QUALITY_FILES.hotpatch));
    expect(description).toContain("Windows 11 Enterprise 24H2 or later");
    expect(description).toContain("virtualization-based security (VBS)");
  });
});

describe("fetchWindowsUpdatePolicies", () => {
  it("loads every template with the kit name, the marker, and the file path", async () => {
    const templates = await loadTemplates();

    expect(templates.map((template) => template.displayName)).toEqual([FU_25H2, FU_26H2, QU_HOTPATCH, QU_STANDARD]);
    for (const template of templates) {
      expect(template.description).toContain(addHydrationMarker(""));
      expect(template._windowsUpdateFilePath).toMatch(/^WindowsUpdates\/Windows-(Feature|Quality)-Update-[\w-]+\.json$/);
    }
  });

  it("leaves out a template without a displayName or @odata.type, as the module reports it failed", async () => {
    serveTemplates({
      "WindowsUpdates/Windows-Feature-Update-25H2.json": JSON.stringify({ displayName: "No type" }),
      "WindowsUpdates/Windows-Feature-Update-26H2.json": JSON.stringify({ "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile" }),
      [QUALITY_FILES.hotpatch]: JSON.stringify({ displayName: "No type" }),
      [QUALITY_FILES.standard]: JSON.stringify({ "@odata.type": "#microsoft.graph.windowsQualityUpdatePolicy", displayName: " " }),
    });

    expect(await fetchWindowsUpdatePolicies()).toEqual([]);
  });
});

describe("executeWindowsUpdateTask (create)", () => {
  it("creates an unassigned feature update profile with the kit name, marker, and Default scope tag", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, FU_25H2);
    const client = createClient();
    const context = createContext(client);

    const result = await executeWindowsUpdateTask(createTask(FU_25H2), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toEqual({
      "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile",
      displayName: FU_25H2,
      description: template.description,
      featureUpdateVersion: "Windows 11, version 25H2",
      installFeatureUpdatesOptional: false,
      installLatestWindows10OnWindows11IneligibleDevice: false,
      roleScopeTagIds: ["0"],
    });
    expect(context.cachedFeatureUpdateProfiles).toEqual([
      { id: "new-id", displayName: FU_25H2, description: template.description },
    ]);
  });

  it.each([
    [QU_HOTPATCH, true],
    [QU_STANDARD, false],
  ])("creates %s unassigned in the quality update policies endpoint", async (name, hotpatchEnabled) => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, name);
    const client = createClient();
    const context = createContext(client);

    const result = await executeWindowsUpdateTask(createTask(name), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(QU_ENDPOINT);
    expect(body).toEqual({
      "@odata.type": "#microsoft.graph.windowsQualityUpdatePolicy",
      displayName: name,
      description: template.description,
      hotpatchEnabled,
      approvalSettings: template.approvalSettings,
      roleScopeTagIds: ["0"],
    });
    expect(context.cachedQualityUpdatePolicies).toEqual([
      { id: "new-id", displayName: name, description: template.description },
    ]);
    expect(context.cachedFeatureUpdateProfiles).toEqual([]);
  });

  it("checks a quality update policy only against the quality update policies list", async () => {
    await loadTemplates();
    const client = createClient();
    const kitPolicy = { id: "old", displayName: QU_HOTPATCH, description: addHydrationMarker("") };

    const existing = await executeWindowsUpdateTask(
      createTask(QU_HOTPATCH),
      createContext(client, { cachedQualityUpdatePolicies: [kitPolicy] })
    );
    expect(existing).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });

    // A same-name object in the feature update profiles list is not the quality update policy.
    const created = await executeWindowsUpdateTask(
      createTask(QU_HOTPATCH),
      createContext(client, { cachedFeatureUpdateProfiles: [kitPolicy], cachedQualityUpdatePolicies: [] })
    );
    expect(created).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post.mock.calls[0][0]).toBe(QU_ENDPOINT);
  });

  it("fails without a create when the quality update policies list was not read on a licensed tenant", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeWindowsUpdateTask(
      createTask(QU_STANDARD),
      createContext(client, {
        hasWindowsAutopatchLicense: true,
        cachedQualityUpdatePolicies: undefined,
        prefetchErrors: { cachedQualityUpdatePolicies: "Forbidden" },
        prefetchErrorStatuses: { cachedQualityUpdatePolicies: 403 },
      })
    );

    expect(result).toMatchObject({ success: false, skipped: false });
    expect(result.error).toMatch(/Could not read the existing Windows quality update policies/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("removes read-only fields and always sends the Default scope tag", () => {
    const body = buildWindowsUpdateBody({
      "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile",
      displayName: FU_25H2,
      description: "d",
      _windowsUpdateFilePath: "WindowsUpdates/x.json",
      id: "id",
      createdDateTime: "2026-01-01",
      lastModifiedDateTime: "2026-01-01",
      version: 3,
      "@odata.context": "ctx",
      assignments: [{ id: "a" }],
      deployableContentDisplayName: "Windows 11, version 25H2",
      endOfSupportDate: "2027-10-01",
      roleScopeTagIds: ["7"],
    });

    expect(body).toEqual({
      "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile",
      displayName: FU_25H2,
      description: "d",
      roleScopeTagIds: ["0"],
    });
  });

  it("removes the common read-only fields from a quality update body and keeps its settings", () => {
    const body = buildWindowsUpdateBody({
      "@odata.type": "#microsoft.graph.windowsQualityUpdatePolicy",
      displayName: QU_HOTPATCH,
      description: "d",
      _windowsUpdateFilePath: "WindowsUpdates/x.json",
      id: "id",
      assignments: [{ id: "a" }],
      hotpatchEnabled: true,
      approvalSettings: [],
      roleScopeTagIds: ["7"],
    });

    expect(body).toEqual({
      "@odata.type": "#microsoft.graph.windowsQualityUpdatePolicy",
      displayName: QU_HOTPATCH,
      description: "d",
      hotpatchEnabled: true,
      approvalSettings: [],
      roleScopeTagIds: ["0"],
    });
  });

  it("writes nothing in preview mode", async () => {
    await loadTemplates();
    const client = createClient();

    for (const name of [FU_26H2, QU_HOTPATCH]) {
      const result = await executeWindowsUpdateTask(createTask(name), createContext(client, { isPreview: true }));
      expect(result).toEqual({ task: expect.anything(), success: true, skipped: false });
    }
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a kit policy that already exists", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeWindowsUpdateTask(
      createTask(FU_26H2),
      createContext(client, {
        cachedFeatureUpdateProfiles: [{ id: "old", displayName: FU_26H2, description: addHydrationMarker("x") }],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a kit policy with the legacy unprefixed name outside strict prefix mode", async () => {
    await loadTemplates();
    const client = createClient();
    const legacy = FU_26H2.slice(IMPORT_PREFIX.length);

    const result = await executeWindowsUpdateTask(
      createTask(FU_26H2),
      createContext(client, {
        cachedFeatureUpdateProfiles: [{ id: "old", displayName: legacy, description: addHydrationMarker("") }],
      })
    );

    expect(result).toMatchObject({ skipped: true, skipKind: "noOp" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("does not match the legacy unprefixed name in strict prefix mode", async () => {
    // The template cache is cleared when the prefix mode changes, so set it first.
    configureImportPrefix({ prefix: IMPORT_PREFIX, strict: true });
    await loadTemplates();
    const client = createClient();
    const legacy = FU_26H2.slice(IMPORT_PREFIX.length);

    const result = await executeWindowsUpdateTask(
      createTask(FU_26H2),
      createContext(client, {
        cachedFeatureUpdateProfiles: [{ id: "old", displayName: legacy, description: addHydrationMarker("") }],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
  });

  it("does not take a same-name policy without the marker as the kit policy", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeWindowsUpdateTask(
      createTask(FU_25H2),
      createContext(client, {
        cachedFeatureUpdateProfiles: [{ id: "admin", displayName: FU_25H2, description: "Created by an admin" }],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
  });

  it("fails without a create when the feature update profiles list was not read on a licensed tenant", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeWindowsUpdateTask(
      createTask(FU_25H2),
      createContext(client, {
        hasWindowsAutopatchLicense: true,
        cachedFeatureUpdateProfiles: undefined,
        prefetchErrors: { cachedFeatureUpdateProfiles: "Forbidden" },
        prefetchErrorStatuses: { cachedFeatureUpdateProfiles: 403 },
      })
    );

    expect(result.success).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.error).toMatch(/Could not read the existing Windows feature update profiles/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a template with an unsupported @odata.type", async () => {
    cacheTemplates("windowsUpdates", [
      {
        "@odata.type": "#microsoft.graph.windowsQualityUpdateProfile",
        displayName: FU_25H2,
        description: addHydrationMarker(""),
        _windowsUpdateFilePath: "WindowsUpdates/Other.json",
      },
    ]);
    const client = createClient();

    const result = await executeWindowsUpdateTask(createTask(FU_25H2), createContext(client));

    expect(result).toMatchObject({
      skipped: true,
      skipKind: "blocked",
      error: "Unsupported @odata.type: #microsoft.graph.windowsQualityUpdateProfile",
    });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails when the template is not loaded", async () => {
    const result = await executeWindowsUpdateTask(createTask(FU_25H2), createContext());

    expect(result).toMatchObject({ success: false, skipped: false, error: "Template not found" });
  });

  it("finds a template by file path or by name", async () => {
    await loadTemplates();

    expect(findWindowsUpdateTemplate({ ...createTask("other"), templatePath: "WindowsUpdates/Windows-Feature-Update-26H2.json" })?.displayName).toBe(FU_26H2);
    expect(findWindowsUpdateTemplate(createTask(FU_25H2))?.displayName).toBe(FU_25H2);
  });
});

describe("Windows Autopatch license", () => {
  it("skips a create without the license and never a delete", () => {
    const context = createContext(createClient(), { hasWindowsAutopatchLicense: false });

    expect(getLicenseSkipReason(createTask(FU_25H2), context)).toBe(LICENSE_SKIP_REASONS.windowsAutopatch);
    expect(LICENSE_SKIP_REASONS.windowsAutopatch).toBe(
      "Missing Windows Autopatch license (requires Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3)"
    );
    expect(getLicenseSkipReason(createTask(FU_25H2, "delete"), context)).toBeUndefined();
    expect(getLicenseSkipReason(createTask(FU_25H2), { ...context, hasWindowsAutopatchLicense: true })).toBeUndefined();
    // No license result (the license check failed): the create is allowed, as in the module.
    expect(getLicenseSkipReason(createTask(FU_25H2), { ...context, hasWindowsAutopatchLicense: undefined })).toBeUndefined();
  });

  it.each([false, true])(
    "skips the run tasks with the license reason and never lists the profiles (preview: %s)",
    async (isPreview) => {
      await loadTemplates();
      const client = createClient();
      client.getCollection.mockRejectedValue(Object.assign(new Error("Bad Request"), { status: 400 }));
      const tasks = [createTask(FU_25H2), createTask(QU_HOTPATCH)];
      const statuses: string[] = [];

      const results = await executeTasks(
        tasks,
        createContext(client, {
          isPreview,
          hasWindowsAutopatchLicense: false,
          cachedFeatureUpdateProfiles: undefined,
          cachedQualityUpdatePolicies: undefined,
          onStatusUpdate: (message) => {
            if (message.type === "error") statuses.push(message.message);
          },
        })
      );

      expect(results).toEqual([
        expect.objectContaining({ skipped: true, skipKind: "blocked", error: LICENSE_SKIP_REASONS.windowsAutopatch }),
        expect.objectContaining({ skipped: true, skipKind: "blocked", error: LICENSE_SKIP_REASONS.windowsAutopatch }),
      ]);
      expect(tasks.map((task) => task.status)).toEqual(["skipped", "skipped"]);
      expect(client.getCollection).not.toHaveBeenCalledWith(expect.stringContaining(ENDPOINT));
      expect(client.getCollection).not.toHaveBeenCalledWith(expect.stringContaining(QU_ENDPOINT));
      expect(statuses).toEqual([]);
      expect(client.post).not.toHaveBeenCalled();
    }
  );

  it("makes delete a clean no-op without listing the profiles or the quality update policies", async () => {
    await loadTemplates();
    const client = createClient();
    client.getCollection.mockRejectedValue(Object.assign(new Error("Bad Request"), { status: 400 }));
    const tasks = [createTask(FU_25H2, "delete"), createTask(QU_STANDARD, "delete")];

    const results = await executeTasks(
      tasks,
      createContext(client, {
        operationMode: "delete",
        hasWindowsAutopatchLicense: false,
        cachedFeatureUpdateProfiles: undefined,
        cachedQualityUpdatePolicies: undefined,
      })
    );

    expect(results).toEqual([
      expect.objectContaining({ success: false, skipped: true, skipKind: "noOp", error: "Missing Windows Autopatch license" }),
      expect.objectContaining({ success: false, skipped: true, skipKind: "noOp", error: "Missing Windows Autopatch license" }),
    ]);
    expect(client.getCollection).not.toHaveBeenCalledWith(expect.stringContaining(ENDPOINT));
    expect(client.getCollection).not.toHaveBeenCalledWith(expect.stringContaining(QU_ENDPOINT));
    expect(client.get).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });
});

describe("Windows updates in a run", () => {
  it("queues every shipped policy and previews them without a write", async () => {
    serveTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["windowsUpdates"], "create");
    expect(tasks.map((task) => [task.category, task.itemName])).toEqual([
      ["windowsUpdates", FU_25H2],
      ["windowsUpdates", FU_26H2],
      ["windowsUpdates", QU_HOTPATCH],
      ["windowsUpdates", QU_STANDARD],
    ]);

    const results = await executeTasks(
      tasks,
      createContext(client, {
        isPreview: true,
        hasWindowsAutopatchLicense: true,
        cachedFeatureUpdateProfiles: undefined,
        cachedQualityUpdatePolicies: undefined,
      })
    );

    expect(results).toEqual(tasks.map(() => expect.objectContaining({ success: true, skipped: false })));
    expect(client.getCollection).toHaveBeenCalledWith(`${ENDPOINT}?$select=id,displayName,description`);
    expect(client.getCollection).toHaveBeenCalledWith(`${QU_ENDPOINT}?$select=id,displayName,description`);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  }, 15000);
});

describe("executeWindowsUpdateTask (delete)", () => {
  function deleteClient(tenantProfile: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${ENDPOINT}/${tenantProfile.id}`) return tenantProfile;
      if (endpoint === `${ENDPOINT}/${tenantProfile.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit policy", async () => {
    await loadTemplates();
    const tenantProfile = { id: "fu-1", displayName: FU_25H2, description: addHydrationMarker("") };
    const client = deleteClient(tenantProfile);

    const result = await executeWindowsUpdateTask(
      createTask(FU_25H2, "delete"),
      createContext(client, { operationMode: "delete", cachedFeatureUpdateProfiles: [tenantProfile] })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${ENDPOINT}/fu-1`, "beta");
  });

  it("does not delete a policy without the hydration marker", async () => {
    await loadTemplates();
    const tenantProfile = { id: "fu-2", displayName: FU_25H2, description: "Created by an admin" };
    const client = deleteClient(tenantProfile);

    const result = await executeWindowsUpdateTask(
      createTask(FU_25H2, "delete"),
      createContext(client, { operationMode: "delete", cachedFeatureUpdateProfiles: [tenantProfile] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("does not delete a kit policy with a name that no template has", async () => {
    await loadTemplates();
    const tenantProfile = { id: "fu-3", displayName: `${IMPORT_PREFIX}Other policy`, description: addHydrationMarker("") };
    const client = deleteClient(tenantProfile);

    const result = await executeWindowsUpdateTask(
      createTask(FU_25H2, "delete"),
      createContext(client, { operationMode: "delete", cachedFeatureUpdateProfiles: [tenantProfile] })
    );

    expect(result).toMatchObject({ skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });

  function qualityDeleteClient(tenantPolicy: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${QU_ENDPOINT}/${tenantPolicy.id}`) return tenantPolicy;
      if (endpoint === `${QU_ENDPOINT}/${tenantPolicy.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit quality update policy from the quality update policies endpoint", async () => {
    await loadTemplates();
    const tenantPolicy = { id: "qu-1", displayName: QU_HOTPATCH, description: addHydrationMarker("") };
    const client = qualityDeleteClient(tenantPolicy);

    const result = await executeWindowsUpdateTask(
      createTask(QU_HOTPATCH, "delete"),
      createContext(client, { operationMode: "delete", cachedQualityUpdatePolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${QU_ENDPOINT}/qu-1`, "beta");
  });

  it("does not delete a quality update policy without the marker or with assignments", async () => {
    await loadTemplates();
    const unmarked = { id: "qu-2", displayName: QU_STANDARD, description: "Created by an admin" };
    const assigned = { id: "qu-3", displayName: QU_HOTPATCH, description: addHydrationMarker("") };

    const unmarkedResult = await executeWindowsUpdateTask(
      createTask(QU_STANDARD, "delete"),
      createContext(qualityDeleteClient(unmarked), { operationMode: "delete", cachedQualityUpdatePolicies: [unmarked] })
    );
    const assignedClient = qualityDeleteClient(assigned, [{ id: "assignment" }]);
    const assignedResult = await executeWindowsUpdateTask(
      createTask(QU_HOTPATCH, "delete"),
      createContext(assignedClient, { operationMode: "delete", cachedQualityUpdatePolicies: [assigned] })
    );

    expect(unmarkedResult).toMatchObject({ success: false, skipped: true });
    expect(assignedResult).toMatchObject({ success: false, skipped: true });
    expect(assignedClient.delete).not.toHaveBeenCalled();
  });

  it("does not delete an assigned policy", async () => {
    await loadTemplates();
    const tenantProfile = { id: "fu-4", displayName: FU_26H2, description: addHydrationMarker("") };
    const client = deleteClient(tenantProfile, [{ id: "assignment" }]);

    const result = await executeWindowsUpdateTask(
      createTask(FU_26H2, "delete"),
      createContext(client, { operationMode: "delete", cachedFeatureUpdateProfiles: [tenantProfile] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });
});
