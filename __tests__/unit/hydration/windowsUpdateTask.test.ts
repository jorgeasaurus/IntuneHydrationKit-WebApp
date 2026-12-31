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
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");
const FU_25H2 = `${IMPORT_PREFIX}Windows 11 25H2 Feature Update`;
const FU_26H2 = `${IMPORT_PREFIX}Windows 11 26H2 Feature Update`;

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

describe("shipped Windows feature update templates", () => {
  it("pins Windows 11 25H2 and 26H2 with unassigned feature update profiles", () => {
    expect(templateCatalog.windowsUpdates).toEqual([
      "WindowsUpdates/Windows-Feature-Update-25H2.json",
      "WindowsUpdates/Windows-Feature-Update-26H2.json",
    ]);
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
});

describe("fetchWindowsUpdatePolicies", () => {
  it("loads both templates with the kit name, the marker, and the file path", async () => {
    const templates = await loadTemplates();

    expect(templates.map((template) => template.displayName)).toEqual([FU_25H2, FU_26H2]);
    for (const template of templates) {
      expect(template.description).toContain(addHydrationMarker(""));
      expect(template._windowsUpdateFilePath).toMatch(/^WindowsUpdates\/Windows-Feature-Update-\d{2}H2\.json$/);
    }
  });

  it("leaves out a template without a displayName or @odata.type, as the module reports it failed", async () => {
    serveTemplates({
      "WindowsUpdates/Windows-Feature-Update-25H2.json": JSON.stringify({ displayName: "No type" }),
      "WindowsUpdates/Windows-Feature-Update-26H2.json": JSON.stringify({ "@odata.type": "#microsoft.graph.windowsFeatureUpdateProfile" }),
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

  it("writes nothing in preview mode", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeWindowsUpdateTask(createTask(FU_26H2), createContext(client, { isPreview: true }));

    expect(result).toEqual({ task: expect.anything(), success: true, skipped: false });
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
      const tasks = [createTask(FU_25H2), createTask(FU_26H2)];
      const statuses: string[] = [];

      const results = await executeTasks(
        tasks,
        createContext(client, {
          isPreview,
          hasWindowsAutopatchLicense: false,
          cachedFeatureUpdateProfiles: undefined,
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
      expect(statuses).toEqual([]);
      expect(client.post).not.toHaveBeenCalled();
    }
  );

  it("makes delete a clean no-op without listing the profiles", async () => {
    await loadTemplates();
    const client = createClient();
    client.getCollection.mockRejectedValue(Object.assign(new Error("Bad Request"), { status: 400 }));
    const task = createTask(FU_25H2, "delete");

    const results = await executeTasks(
      [task],
      createContext(client, { operationMode: "delete", hasWindowsAutopatchLicense: false, cachedFeatureUpdateProfiles: undefined })
    );

    expect(results).toEqual([
      expect.objectContaining({ success: false, skipped: true, skipKind: "noOp", error: "Missing Windows Autopatch license" }),
    ]);
    expect(client.getCollection).not.toHaveBeenCalledWith(expect.stringContaining(ENDPOINT));
    expect(client.get).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });
});

describe("Windows feature updates in a run", () => {
  it("queues both shipped policies and previews them without a write", async () => {
    serveTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["windowsUpdates"], "create");
    expect(tasks.map((task) => [task.category, task.itemName])).toEqual([
      ["windowsUpdates", FU_25H2],
      ["windowsUpdates", FU_26H2],
    ]);

    const results = await executeTasks(
      tasks,
      createContext(client, { isPreview: true, hasWindowsAutopatchLicense: true, cachedFeatureUpdateProfiles: undefined })
    );

    expect(results).toEqual([
      expect.objectContaining({ success: true, skipped: false }),
      expect.objectContaining({ success: true, skipped: false }),
    ]);
    expect(client.getCollection).toHaveBeenCalledWith(`${ENDPOINT}?$select=id,displayName,description`);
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
