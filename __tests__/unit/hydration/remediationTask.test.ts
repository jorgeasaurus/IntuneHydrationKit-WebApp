// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import {
  REMEDIATION_UNAVAILABLE_REASONS,
  buildRemediationBody,
  executeRemediationTask,
  findRemediationTemplate,
} from "@/lib/hydration/taskExecutors/remediationTask";
import { LICENSE_SKIP_REASONS, getLicenseSkipReason } from "@/lib/hydration/utils";
import { cacheTemplates, clearCategoryCache, fetchRemediationTemplates, type RemediationTemplate } from "@/lib/templates/loader";
import { IMPORT_PREFIX, addHydrationMarker, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/deviceHealthScripts";
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");
const DISK_CLEANUP = `${IMPORT_PREFIX}Windows - Disk Cleanup`;
const TIME_SYNC = `${IMPORT_PREFIX}Windows - Time Synchronization`;

function readShipped(relativePath: string): string {
  return readFileSync(path.join(TEMPLATES_DIR, relativePath), "utf8");
}

function decodeBase64Utf8(value: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
}

/** Serves files to the loader as the browser does. `files` replaces the shipped content of a path. */
function serveTemplates(files: Record<string, string | null> = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const relativePath = decodeURIComponent(url.replace(/^\/IntuneTemplates\//, ""));
    if (Object.hasOwn(files, relativePath)) {
      const content = files[relativePath];
      return content === null
        ? new Response(null, { status: 404, statusText: "Not Found" })
        : new Response(content, { status: 200 });
    }
    return new Response(readShipped(relativePath), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function loadTemplates(): Promise<RemediationTemplate[]> {
  serveTemplates();
  const templates = await fetchRemediationTemplates();
  cacheTemplates("remediations", templates);
  return templates;
}

function findLoaded(templates: RemediationTemplate[], name: string): RemediationTemplate {
  const template = templates.find((item) => item.displayName === name);
  if (!template) throw new Error(`No template ${name}`);
  return template;
}

function createTask(itemName: string, operation: HydrationTask["operation"] = "create"): HydrationTask {
  return { id: `remediation-${itemName}`, category: "remediations", operation, itemName, status: "pending" };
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
    cachedDeviceHealthScripts: [],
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
  clearCategoryCache("remediations");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Windows remediation templates", () => {
  it("has the Disk Cleanup and Time Synchronization packages", () => {
    expect(templateCatalog.remediations).toEqual([
      "Remediations/Windows-Disk-Cleanup/Windows-Disk-Cleanup.json",
      "Remediations/Windows-Time-Sync/Windows-Time-Sync.json",
    ]);
  });

  it.each(templateCatalog.remediations)("%s bundles its detection and remediation scripts", (file) => {
    const template = JSON.parse(readShipped(file));
    const folder = path.posix.dirname(file);

    expect(template["@odata.type"]).toBe("#microsoft.graph.deviceHealthScript");
    expect(template.runAsAccount).toBe("system");
    expect(template.isGlobalScript).toBe(false);
    expect(template.roleScopeTagIds).toEqual(["0"]);
    expect(template).not.toHaveProperty("assignments");
    expect(readShipped(`${folder}/${template.detectionScriptFile}`).trim()).not.toBe("");
    expect(readShipped(`${folder}/${template.remediationScriptFile}`).trim()).not.toBe("");
  });
});

describe("fetchRemediationTemplates", () => {
  it("loads both templates with the kit name, the marker, and base64 scripts", async () => {
    const templates = await loadTemplates();

    expect(templates.map((template) => template.displayName)).toEqual([DISK_CLEANUP, TIME_SYNC]);
    const template = findLoaded(templates, TIME_SYNC);
    expect(template.description).toBe(addHydrationMarker(JSON.parse(readShipped(template._remediationFilePath)).description));
    expect(decodeBase64Utf8(template.detectionScriptContent)).toBe(readShipped("Remediations/Windows-Time-Sync/detect.ps1"));
    expect(decodeBase64Utf8(template.remediationScriptContent ?? "")).toBe(
      readShipped("Remediations/Windows-Time-Sync/remediate.ps1")
    );
    expect(template).not.toHaveProperty("detectionScriptFile");
    expect(template).not.toHaveProperty("remediationScriptFile");
  });

  it("encodes the UTF-8 bytes of a script and drops a byte order mark", async () => {
    serveTemplates({ "Remediations/Windows-Time-Sync/detect.ps1": "\uFEFFWrite-Output 'Größe'" });

    const template = findLoaded(await fetchRemediationTemplates(), TIME_SYNC);

    expect(template.detectionScriptContent).toBe(Buffer.from("Write-Output 'Größe'", "utf8").toString("base64"));
  });

  it.each(["../../package.json", "/etc/passwd", "sub\\detect.ps1", "C:/detect.ps1", "./detect.ps1"])(
    "refuses the script path %s and reports the template as failed",
    async (scriptFile) => {
      const json = JSON.parse(readShipped("Remediations/Windows-Time-Sync/Windows-Time-Sync.json"));
      const fetchMock = serveTemplates({
        "Remediations/Windows-Time-Sync/Windows-Time-Sync.json": JSON.stringify({ ...json, detectionScriptFile: scriptFile }),
      });
      const report = { failedFiles: [] as string[] };

      const templates = await fetchRemediationTemplates(report);

      expect(templates.map((template) => template.displayName)).toEqual([DISK_CLEANUP]);
      expect(report.failedFiles).toEqual(["Remediations/Windows-Time-Sync/Windows-Time-Sync.json"]);
      expect(fetchMock.mock.calls.map(([url]) => url)).not.toContainEqual(expect.stringContaining("package.json"));
    }
  );

  it.each([
    ["is empty", "   "],
    ["cannot be read", null],
  ])("leaves out a template whose detection script %s", async (_label, content) => {
    serveTemplates({ "Remediations/Windows-Disk-Cleanup/detect.ps1": content });
    const report = { failedFiles: [] as string[] };

    const templates = await fetchRemediationTemplates(report);

    expect(templates.map((template) => template.displayName)).toEqual([TIME_SYNC]);
    expect(report.failedFiles).toEqual(["Remediations/Windows-Disk-Cleanup/Windows-Disk-Cleanup.json"]);
  });
});

describe("executeRemediationTask (create)", () => {
  it("creates an unassigned remediation with the kit name, marker, and both scripts", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, DISK_CLEANUP);
    const client = createClient();
    const context = createContext(client);

    const result = await executeRemediationTask(createTask(DISK_CLEANUP), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toMatchObject({
      "@odata.type": "#microsoft.graph.deviceHealthScript",
      displayName: DISK_CLEANUP,
      description: template.description,
      publisher: "Intune Hydration Kit",
      runAsAccount: "system",
      runAs32Bit: false,
      enforceSignatureCheck: false,
      isGlobalScript: false,
      roleScopeTagIds: ["0"],
      detectionScriptContent: template.detectionScriptContent,
      remediationScriptContent: template.remediationScriptContent,
    });
    for (const field of ["_remediationFilePath", "detectionScriptFile", "remediationScriptFile", "assignments"]) {
      expect(body).not.toHaveProperty(field);
    }
    expect(context.cachedDeviceHealthScripts).toEqual([
      { id: "new-id", displayName: DISK_CLEANUP, description: template.description },
    ]);
  });

  it("writes nothing in preview mode", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(createTask(TIME_SYNC), createContext(client, { isPreview: true }));

    expect(result).toEqual({ task: expect.anything(), success: true, skipped: false });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a kit remediation that already exists", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, {
        cachedDeviceHealthScripts: [{ id: "old", displayName: TIME_SYNC, description: addHydrationMarker("x") }],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a kit remediation with the legacy unprefixed name outside strict prefix mode", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, {
        cachedDeviceHealthScripts: [
          { id: "old", displayName: "Windows - Time Synchronization", description: addHydrationMarker("x") },
        ],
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

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, {
        cachedDeviceHealthScripts: [
          { id: "old", displayName: "Windows - Time Synchronization", description: addHydrationMarker("x") },
        ],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
  });

  it("does not take a same-name remediation without the marker as the kit remediation", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, { cachedDeviceHealthScripts: [{ id: "admin", displayName: TIME_SYNC, description: "Admin script" }] })
    );

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
  });

  it("fails without a create when the device health scripts list was not read", async () => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, {
        cachedDeviceHealthScripts: undefined,
        prefetchErrors: { cachedDeviceHealthScripts: "Service unavailable" },
        prefetchErrorStatuses: { cachedDeviceHealthScripts: 503 },
      })
    );

    expect(result.success).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.error).toMatch(/Could not read the existing Windows Remediations/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it.each([
    [403, "Forbidden", REMEDIATION_UNAVAILABLE_REASONS.permissions],
    [404, "Resource not found", REMEDIATION_UNAVAILABLE_REASONS.featureUnavailable],
    [400, "The tenant is not licensed for this feature", REMEDIATION_UNAVAILABLE_REASONS.featureUnavailable],
  ])("skips when the device health scripts list returns HTTP %i", async (status, message, reason) => {
    await loadTemplates();
    const client = createClient();

    const result = await executeRemediationTask(
      createTask(TIME_SYNC),
      createContext(client, {
        cachedDeviceHealthScripts: undefined,
        prefetchErrors: { cachedDeviceHealthScripts: message },
        prefetchErrorStatuses: { cachedDeviceHealthScripts: status },
      })
    );

    expect(result).toMatchObject({ success: false, skipped: true, skipKind: "blocked", error: reason });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails when the template is not loaded", async () => {
    const client = createClient();

    const result = await executeRemediationTask(createTask("Missing"), createContext(client));

    expect(result).toMatchObject({ success: false, skipped: false, error: "Template not found" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("finds a template by file path or by name", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, DISK_CLEANUP);

    expect(findRemediationTemplate({ ...createTask("other"), templatePath: template._remediationFilePath })).toBe(template);
    expect(findRemediationTemplate(createTask(DISK_CLEANUP))).toBe(template);
  });

  it("sends no remediationScriptContent for a detection-only template and adds the Default scope tag", () => {
    const body = buildRemediationBody({
      displayName: "[IHD] Detect only",
      description: "d",
      detectionScriptContent: "ZXhpdCAw",
      _remediationFilePath: "Remediations/X/X.json",
    });

    expect(body).not.toHaveProperty("remediationScriptContent");
    expect(body.roleScopeTagIds).toEqual(["0"]);
    expect(body.isGlobalScript).toBe(false);
  });
});

describe("Windows Remediations license", () => {
  it("skips a create without the license and never a delete", () => {
    const context = createContext(createClient(), { hasWindowsRemediationLicense: false });

    expect(getLicenseSkipReason(createTask(TIME_SYNC), context)).toBe(LICENSE_SKIP_REASONS.remediation);
    expect(getLicenseSkipReason(createTask(TIME_SYNC, "delete"), context)).toBeUndefined();
    expect(getLicenseSkipReason(createTask(TIME_SYNC), { ...context, hasWindowsRemediationLicense: true })).toBeUndefined();
    // No license result (the license check failed): the create is allowed, as in the module.
    expect(getLicenseSkipReason(createTask(TIME_SYNC), { ...context, hasWindowsRemediationLicense: undefined })).toBeUndefined();
  });

  it.each([false, true])("reports the run task as blocked and sends no create (preview: %s)", async (isPreview) => {
    await loadTemplates();
    const client = createClient();
    const task = createTask(TIME_SYNC);

    const results = await executeTasks(
      [task],
      createContext(client, { isPreview, hasWindowsRemediationLicense: false, cachedDeviceHealthScripts: undefined })
    );

    expect(results).toEqual([
      expect.objectContaining({ skipped: true, skipKind: "blocked", error: LICENSE_SKIP_REASONS.remediation }),
    ]);
    expect(task.status).toBe("skipped");
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe("Windows Remediations in a run", () => {
  it("prefetches the device health scripts and makes no write in preview mode", async () => {
    await loadTemplates();
    const client = createClient();
    const task = createTask(DISK_CLEANUP);

    const results = await executeTasks(
      [task],
      createContext(client, { isPreview: true, hasWindowsRemediationLicense: true, cachedDeviceHealthScripts: undefined })
    );

    expect(results).toEqual([expect.objectContaining({ success: true, skipped: false })]);
    expect(client.getCollection).toHaveBeenCalledWith(`${ENDPOINT}?$select=id,displayName,description`);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("queues both shipped remediations and previews them without a write", async () => {
    serveTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["remediations"], "create");
    expect(tasks.map((task) => [task.category, task.itemName])).toEqual([
      ["remediations", DISK_CLEANUP],
      ["remediations", TIME_SYNC],
    ]);

    const results = await executeTasks(
      tasks,
      createContext(client, { isPreview: true, hasWindowsRemediationLicense: true, cachedDeviceHealthScripts: undefined })
    );

    expect(results).toEqual([
      expect.objectContaining({ success: true, skipped: false }),
      expect.objectContaining({ success: true, skipped: false }),
    ]);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  }, 15000);

  it("skips the task when the tenant returns 403 for the device health scripts list", async () => {
    await loadTemplates();
    const client = createClient();
    client.getCollection.mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const task = createTask(DISK_CLEANUP);

    const results = await executeTasks(
      [task],
      createContext(client, { hasWindowsRemediationLicense: true, cachedDeviceHealthScripts: undefined })
    );

    expect(results).toEqual([
      expect.objectContaining({ skipped: true, skipKind: "blocked", error: REMEDIATION_UNAVAILABLE_REASONS.permissions }),
    ]);
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe("executeRemediationTask (delete)", () => {
  function deleteClient(tenantScript: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${ENDPOINT}/${tenantScript.id}`) return tenantScript;
      if (endpoint === `${ENDPOINT}/${tenantScript.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit remediation", async () => {
    await loadTemplates();
    const tenantScript = { id: "script-1", displayName: DISK_CLEANUP, description: addHydrationMarker("") };
    const client = deleteClient(tenantScript);

    const result = await executeRemediationTask(
      createTask(DISK_CLEANUP, "delete"),
      createContext(client, { operationMode: "delete", cachedDeviceHealthScripts: [tenantScript] })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${ENDPOINT}/script-1`, "beta");
  });

  it("does not delete a remediation without the hydration marker", async () => {
    await loadTemplates();
    const tenantScript = { id: "script-2", displayName: DISK_CLEANUP, description: "Created by an admin" };
    const client = deleteClient(tenantScript);

    const result = await executeRemediationTask(
      createTask(DISK_CLEANUP, "delete"),
      createContext(client, { operationMode: "delete", cachedDeviceHealthScripts: [tenantScript] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("does not delete a kit remediation with a name that no template has", async () => {
    await loadTemplates();
    const tenantScript = { id: "script-3", displayName: `${IMPORT_PREFIX}Other script`, description: addHydrationMarker("") };
    const client = deleteClient(tenantScript);

    const result = await executeRemediationTask(
      createTask(DISK_CLEANUP, "delete"),
      createContext(client, { operationMode: "delete", cachedDeviceHealthScripts: [tenantScript] })
    );

    expect(result).toMatchObject({ skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("does not delete an assigned remediation", async () => {
    await loadTemplates();
    const tenantScript = { id: "script-4", displayName: TIME_SYNC, description: addHydrationMarker("") };
    const client = deleteClient(tenantScript, [{ id: "assignment" }]);

    const result = await executeRemediationTask(
      createTask(TIME_SYNC, "delete"),
      createContext(client, { operationMode: "delete", cachedDeviceHealthScripts: [tenantScript] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });
});
