// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import { executeSettingsCatalogCategoryTask } from "@/lib/hydration/taskExecutors/settingsCatalogCategoryTask";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import { findTemplatePlaceholders } from "@/lib/hydration/templatePlaceholders";
import {
  DEFENDER_FOR_ENDPOINT_BASELINE_TEMPLATE_BASE_ID,
  LICENSE_SKIP_REASONS,
  findSecurityBaselineTemplate,
  getLicenseSkipReason,
  isDefenderForEndpointBaseline,
} from "@/lib/hydration/utils";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchSecurityBaselinePolicies,
  type SecurityBaselineTemplate,
} from "@/lib/templates/loader";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/configurationPolicies";
const M365_NAME = "Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512";
const MDE_NAME = "Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1";
const M365_TEMPLATE_ID = "90316f12-246d-44c6-a767-f87692e86083_3";
const MDE_TEMPLATE_ID = "49b8320f-e179-472e-8e2c-2fde00289ca2_1";
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");

function readShippedRaw(relativePath: string): string {
  return readFileSync(path.join(TEMPLATES_DIR, relativePath), "utf8");
}

function readShippedTemplate(relativePath: string): Record<string, unknown> {
  return JSON.parse(readShippedRaw(relativePath));
}

/** Serves the shipped template files to the loader, as the browser does. */
function serveShippedTemplates() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const relativePath = decodeURIComponent(url.replace(/^\/IntuneTemplates\//, ""));
      return new Response(readShippedRaw(relativePath), { status: 200 });
    })
  );
}

/** Counts the objects at any depth that have the given key. */
function countKey(value: unknown, key: string): number {
  if (Array.isArray(value)) return value.reduce((total: number, item) => total + countKey(item, key), 0);
  if (!value || typeof value !== "object") return 0;
  return Object.entries(value as Record<string, unknown>).reduce(
    (total, [entryKey, entryValue]) => total + (entryKey === key ? 1 : 0) + countKey(entryValue, key),
    0
  );
}

/** The settings as the Settings Catalog cleaner sends them: no `id` and no @odata annotations other than the type. */
function stripReadOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripReadOnly);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "id" && (!/@odata\./.test(key) || key === "@odata.type"))
      .map(([key, entryValue]) => [key, stripReadOnly(entryValue)])
  );
}

function findLoaded(templates: SecurityBaselineTemplate[], name: string): SecurityBaselineTemplate {
  const template = templates.find((item) => item.name.includes(name));
  if (!template) throw new Error(`No security baseline template ${name}`);
  return template;
}

function createTask(
  template: SecurityBaselineTemplate,
  operation: HydrationTask["operation"] = "create"
): HydrationTask {
  return {
    id: `sb-${template.name}`,
    category: "securityBaselines",
    operation,
    itemName: template.name,
    status: "pending",
  };
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn<(endpoint: string, body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({
      id: "new-id",
    })),
    delete: vi.fn().mockResolvedValue(undefined),
    patch: vi.fn(),
  };
}

function createContext(client = createClient(), overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: client as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedSettingsCatalogPolicies: [],
    hasDefenderForEndpointLicense: true,
    ...overrides,
  };
}

async function loadTemplates(): Promise<SecurityBaselineTemplate[]> {
  serveShippedTemplates();
  const templates = await fetchSecurityBaselinePolicies();
  cacheTemplates("securityBaselines", templates);
  return templates;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  clearCategoryCache("securityBaselines");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Microsoft security baseline templates", () => {
  it("bundles the Microsoft 365 Apps and Defender for Endpoint baselines in the WINDOWS settings catalog folder", () => {
    const names = templateCatalog.securityBaselines.map((file) => readShippedTemplate(file).name);
    expect(names.toSorted()).toEqual([M365_NAME, MDE_NAME]);
    for (const file of templateCatalog.securityBaselines) {
      expect(file).toMatch(/^SecurityBaselines\/WINDOWS\/IntuneManagement\/SettingsCatalog\/.+\.json$/);
    }
  });

  it.each([
    [M365_NAME, M365_TEMPLATE_ID, "Microsoft 365 Apps for Enterprise Security Baseline", "Version 2512", 134],
    [MDE_NAME, MDE_TEMPLATE_ID, "Microsoft Defender for Endpoint Security Baseline", "Version 24H1", 65],
  ])("ships %s unassigned with its baseline template reference", (name, templateId, displayName, version, count) => {
    const file = templateCatalog.securityBaselines.find((entry) => entry.includes(name));
    expect(file).toBeDefined();
    const template = readShippedTemplate(file!);

    expect(template["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
    expect(template.platforms).toBe("windows10");
    expect(template.technologies).toBe("mdm");
    expect(template.roleScopeTagIds).toEqual(["0"]);
    expect(template).not.toHaveProperty("assignments");
    expect(template.templateReference).toMatchObject({
      templateId,
      templateFamily: "baseline",
      templateDisplayName: displayName,
      templateDisplayVersion: version,
    });
    expect(findTemplatePlaceholders(template)).toEqual([]);

    const settings = template.settings as Array<{ settingInstance: Record<string, unknown> }>;
    expect(settings).toHaveLength(count);
    for (const setting of settings) {
      expect(setting.settingInstance.settingInstanceTemplateReference).toMatchObject({
        settingInstanceTemplateId: expect.any(String),
      });
    }
  });
});

describe("executeSecurityBaselineTask (create)", () => {
  it.each([
    [M365_NAME, M365_TEMPLATE_ID],
    [MDE_NAME, MDE_TEMPLATE_ID],
  ])("creates %s with templateReference and every setting and value template reference", async (name, templateId) => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, name);
    const client = createClient();
    const context = createContext(client);

    const result = await executeSettingsCatalogCategoryTask(createTask(template), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toMatchObject({
      name: `[IHD] ${name}`,
      platforms: "windows10",
      technologies: "mdm",
      roleScopeTagIds: ["0"],
      templateReference: { templateId },
    });
    expect(body.description).toContain("Imported by Intune Hydration Kit");
    expect(body).not.toHaveProperty("_securityBaselineFilePath");
    expect(body).not.toHaveProperty("displayName");
    expect(body).not.toHaveProperty("assignments");

    const shippedSettings = readShippedTemplate(template._securityBaselineFilePath).settings;
    expect(body.settings).toEqual(stripReadOnly(shippedSettings));
    for (const key of ["settingInstanceTemplateReference", "settingValueTemplateReference"]) {
      expect(countKey(body.settings, key)).toBe(countKey(shippedSettings, key));
      expect(countKey(body.settings, key)).toBeGreaterThan(0);
    }
    expect(context.cachedSettingsCatalogPolicies).toEqual([{ id: "new-id", name: template.name, description: "" }]);
  });

  it("writes nothing in preview mode during full queue execution", async () => {
    serveShippedTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["securityBaselines"], "create");
    expect(tasks).toHaveLength(2);

    const results = await executeTasks(
      tasks,
      createContext(client, { isPreview: true, cachedSettingsCatalogPolicies: undefined })
    );

    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toMatchObject({ success: true, skipped: false });
    }
    expect(client.getCollection).toHaveBeenCalledWith(
      "/deviceManagement/configurationPolicies?$select=id,name,description"
    );
    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("skips a policy that already exists in the tenant", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, M365_NAME);
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template),
      createContext(client, { cachedSettingsCatalogPolicies: [{ id: "old", name: template.name, description: "" }] })
    );

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails when the template is not loaded", async () => {
    const client = createClient();
    const task: HydrationTask = {
      id: "x",
      category: "securityBaselines",
      operation: "create",
      itemName: "Missing",
      status: "pending",
    };

    const result = await executeSettingsCatalogCategoryTask(task, createContext(client));

    expect(result).toMatchObject({ success: false, skipped: false, error: "Template not found" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails without a create when the Settings Catalog list was not loaded", async () => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, M365_NAME)),
      createContext(client, { cachedSettingsCatalogPolicies: undefined })
    );

    expect(result.success).toBe(false);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("finds a template by file path or by name", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, MDE_NAME);

    expect(
      findSecurityBaselineTemplate({
        ...createTask(template),
        itemName: "other",
        templatePath: template._securityBaselineFilePath,
      })
    ).toBe(template);
    expect(findSecurityBaselineTemplate(createTask(template))).toBe(template);
  });
});

describe("Microsoft Defender for Endpoint license gating", () => {
  it("matches the Defender for Endpoint baseline by template ID with any version, as Import-IntuneBaseline does", () => {
    expect(DEFENDER_FOR_ENDPOINT_BASELINE_TEMPLATE_BASE_ID).toBe("49b8320f-e179-472e-8e2c-2fde00289ca2");
    expect(isDefenderForEndpointBaseline({ templateReference: { templateId: MDE_TEMPLATE_ID } })).toBe(true);
    expect(
      isDefenderForEndpointBaseline({ templateReference: { templateId: "49b8320f-e179-472e-8e2c-2fde00289ca2_7" } })
    ).toBe(true);
    expect(isDefenderForEndpointBaseline({ templateReference: { templateId: M365_TEMPLATE_ID } })).toBe(false);
    expect(
      isDefenderForEndpointBaseline({ templateReference: { templateId: "49b8320f-e179-472e-8e2c-2fde00289ca2" } })
    ).toBe(false);
    expect(isDefenderForEndpointBaseline({})).toBe(false);
    expect(isDefenderForEndpointBaseline({ templateReference: null })).toBe(false);
  });

  it("skips only the Defender for Endpoint baseline create without the license and never gates deletes", async () => {
    const templates = await loadTemplates();
    const mde = findLoaded(templates, MDE_NAME);
    const m365 = findLoaded(templates, M365_NAME);
    const context = createContext(createClient(), { hasDefenderForEndpointLicense: false });

    expect(LICENSE_SKIP_REASONS.defenderForEndpoint).toBe(
      "Missing Microsoft Defender for Endpoint license (requires Defender for Endpoint Plan 1 or Plan 2, Defender for Business, or a suite that includes one)"
    );
    expect(getLicenseSkipReason(createTask(mde), context)).toBe(LICENSE_SKIP_REASONS.defenderForEndpoint);
    expect(getLicenseSkipReason(createTask(m365), context)).toBeUndefined();
    expect(getLicenseSkipReason(createTask(mde, "delete"), context)).toBeUndefined();
    expect(getLicenseSkipReason(createTask(mde), { ...context, hasDefenderForEndpointLicense: true })).toBeUndefined();
    // When the license check did not run, creates are allowed (the module fails open on a check error).
    expect(
      getLicenseSkipReason(createTask(mde), { ...context, hasDefenderForEndpointLicense: undefined })
    ).toBeUndefined();
  });

  it.each([false, true])(
    "skips the Defender for Endpoint baseline and still creates the Microsoft 365 Apps baseline without the license (preview: %s)",
    async (isPreview) => {
      serveShippedTemplates();
      const client = createClient();
      const tasks = await buildTaskQueueAsync(["securityBaselines"], "create");

      const results = await executeTasks(
        tasks,
        createContext(client, { isPreview, hasDefenderForEndpointLicense: false })
      );

      expect(results).toHaveLength(2);
      const mdeResult = results.find((result) => result.task.itemName.includes(MDE_NAME));
      const m365Result = results.find((result) => result.task.itemName.includes(M365_NAME));
      expect(mdeResult).toMatchObject({
        skipped: true,
        skipKind: "blocked",
        error: LICENSE_SKIP_REASONS.defenderForEndpoint,
      });
      expect(m365Result).toMatchObject({ success: true, skipped: false });
      if (isPreview) {
        expect(client.post).not.toHaveBeenCalled();
      } else {
        expect(client.post).toHaveBeenCalledTimes(1);
        expect(client.post.mock.calls[0][1]).toMatchObject({
          name: `[IHD] ${M365_NAME}`,
          templateReference: { templateId: M365_TEMPLATE_ID },
        });
      }
      expect(client.patch).not.toHaveBeenCalled();
      expect(client.delete).not.toHaveBeenCalled();
    }
  );

  it("blocks a direct executor create of the Defender for Endpoint baseline without the license", async () => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, MDE_NAME)),
      createContext(client, { hasDefenderForEndpointLicense: false })
    );

    expect(result).toMatchObject({
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: LICENSE_SKIP_REASONS.defenderForEndpoint,
    });
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe("executeSecurityBaselineTask (delete)", () => {
  function deleteClient(tenantPolicy: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}`) return tenantPolicy;
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit Defender for Endpoint baseline even when the license is missing", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, MDE_NAME);
    const tenantPolicy = { id: "sb-1", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, {
        operationMode: "delete",
        hasDefenderForEndpointLicense: false,
        cachedSettingsCatalogPolicies: [tenantPolicy],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${ENDPOINT}/sb-1`, "beta");
  });

  it("does not delete a policy without the hydration marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, M365_NAME);
    const tenantPolicy = { id: "sb-2", name: template.name, description: "Created by an admin" };
    const client = deleteClient(tenantPolicy);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, { operationMode: "delete", cachedSettingsCatalogPolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("does not delete an assigned policy", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, M365_NAME);
    const tenantPolicy = { id: "sb-3", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy, [{ id: "assignment" }]);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, { operationMode: "delete", cachedSettingsCatalogPolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });
});
