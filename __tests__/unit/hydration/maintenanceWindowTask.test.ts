// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import {
  executeSettingsCatalogCategoryTask,
  findSettingsCatalogCategoryTemplate,
} from "@/lib/hydration/taskExecutors/settingsCatalogCategoryTask";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import { findTemplatePlaceholders } from "@/lib/hydration/templatePlaceholders";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchMaintenanceWindowPolicies,
  type MaintenanceWindowTemplate,
} from "@/lib/templates/loader";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/configurationPolicies";
const TEMPLATE_ID = "376dba80-ed56-46a7-9975-a655e95ff24c_1";
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");

const WORKLOAD_TYPE_ID = "device_vendor_msft_maintenancewindows_workloadtype";
const ENABLE_ID = "device_vendor_msft_maintenancewindows_enablemaintenancewindows";

type SettingInstance = {
  settingDefinitionId: string;
  settingInstanceTemplateReference?: { settingInstanceTemplateId?: string } | null;
  choiceSettingValue?: { settingValueTemplateReference?: { settingValueTemplateId?: string } | null };
  choiceSettingCollectionValue?: Array<{
    settingValueTemplateReference?: { settingValueTemplateId?: string } | null;
  }>;
};

function findRootSetting(settings: unknown, definitionId: string): SettingInstance {
  const instances = (settings as Array<{ settingInstance: SettingInstance }>).map((setting) => setting.settingInstance);
  const instance = instances.find((item) => item.settingDefinitionId === definitionId);
  if (!instance) throw new Error(`No root setting ${definitionId}`);
  return instance;
}

/**
 * Graph rejects a policy created from the maintenance windows template unless its
 * root settings carry the template's setting instance and value template references.
 */
function expectTemplateReferences(settings: unknown) {
  const workloadType = findRootSetting(settings, WORKLOAD_TYPE_ID);
  expect(workloadType.settingInstanceTemplateReference?.settingInstanceTemplateId).toBe(
    "a582b4f4-3a25-474b-8425-4de7a0b4363d"
  );
  expect(workloadType.choiceSettingCollectionValue?.[0]?.settingValueTemplateReference?.settingValueTemplateId).toBe(
    "66ab3b65-4c46-4380-aa60-b05250a86b4d"
  );

  const enable = findRootSetting(settings, ENABLE_ID);
  expect(enable.settingInstanceTemplateReference?.settingInstanceTemplateId).toBe(
    "1604f223-5f9b-47f0-9906-4c624c2f3d06"
  );
  expect(enable.choiceSettingValue?.settingValueTemplateReference?.settingValueTemplateId).toBe(
    "32a09fc8-4de9-481b-b2f6-8ea8f8a1462f"
  );
}

function readShippedTemplate(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(TEMPLATES_DIR, relativePath), "utf8"));
}

/** Serves the shipped template files to the loader, as the browser does. */
function serveShippedTemplates() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const relativePath = decodeURIComponent(url.replace(/^\/IntuneTemplates\//, ""));
      return new Response(readFileSync(path.join(TEMPLATES_DIR, relativePath), "utf8"), { status: 200 });
    })
  );
}

function findLoaded(templates: MaintenanceWindowTemplate[], kind: "Weekly" | "Monthly") {
  const template = templates.find((item) => item.name.includes(kind));
  if (!template) throw new Error(`No ${kind} maintenance window template`);
  return template;
}

function createTask(
  template: MaintenanceWindowTemplate,
  operation: HydrationTask["operation"] = "create"
): HydrationTask {
  return {
    id: `mw-${template.name}`,
    category: "maintenanceWindows",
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
    ...overrides,
  };
}

async function loadTemplates(): Promise<MaintenanceWindowTemplate[]> {
  serveShippedTemplates();
  const templates = await fetchMaintenanceWindowPolicies();
  cacheTemplates("maintenanceWindows", templates);
  return templates;
}

afterEach(() => {
  clearCategoryCache("maintenanceWindows");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Windows maintenance window templates", () => {
  it("bundles a weekly and a monthly maintenance window in the WINDOWS settings catalog folder", () => {
    const names = templateCatalog.maintenanceWindows.map((file) => readShippedTemplate(file).name);
    expect(names.toSorted()).toEqual([
      "Win - Maintenance Window - Monthly Fourth Saturday",
      "Win - Maintenance Window - Weekly Sunday Overnight",
    ]);
    for (const file of templateCatalog.maintenanceWindows) {
      expect(file).toMatch(/^MaintenanceWindows\/WINDOWS\/IntuneManagement\/SettingsCatalog\/.+\.json$/);
    }
  });

  it.each(templateCatalog.maintenanceWindows)(
    "%s is a Maintenance windows Settings Catalog policy for Windows MDM with the 24H2 KB5077181 note",
    (file) => {
      const template = readShippedTemplate(file);

      expect(template["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
      expect(template.platforms).toBe("windows10");
      expect(template.technologies).toBe("mdm");
      expect(template.roleScopeTagIds).toEqual(["0"]);
      expect(template.templateReference).toMatchObject({
        templateId: TEMPLATE_ID,
        templateFamily: "maintenanceWindows",
      });
      expect(String(template.description)).toMatch(/Windows 11, version 24H2 with KB5077181 \(build 26100\.7840\)/);
      expect(findTemplatePlaceholders(template)).toEqual([]);
      expect(Array.isArray(template.settings)).toBe(true);
      expect((template.settings as unknown[]).length).toBe(2);
    }
  );

  it.each(templateCatalog.maintenanceWindows)(
    "%s carries the setting template references on its root settings",
    (file) => {
      expectTemplateReferences(readShippedTemplate(file).settings);
    }
  );

  it("rejects root settings with null template references", () => {
    const settings = [
      { settingInstance: { settingDefinitionId: WORKLOAD_TYPE_ID, settingInstanceTemplateReference: null } },
      { settingInstance: { settingDefinitionId: ENABLE_ID, settingInstanceTemplateReference: null } },
    ];
    expect(() => expectTemplateReferences(settings)).toThrow();
  });
});

describe("executeMaintenanceWindowTask (create)", () => {
  it("creates a maintenance window as a Settings Catalog policy with templateReference, kit name, and marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Weekly");
    const client = createClient();
    const context = createContext(client);

    const result = await executeSettingsCatalogCategoryTask(createTask(template), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toMatchObject({
      name: template.name,
      description: template.description,
      platforms: "windows10",
      technologies: "mdm",
      roleScopeTagIds: ["0"],
      templateReference: { templateId: TEMPLATE_ID },
    });
    expect(body.name).toBe("[IHD] Win - Maintenance Window - Weekly Sunday Overnight");
    expect(body.description).toContain("Imported by Intune Hydration Kit");
    expect(body).not.toHaveProperty("_maintenanceWindowFilePath");
    expect(body).not.toHaveProperty("displayName");
    // The cleaner removes the setting index ("id") and keeps every setting instance.
    const shippedSettings = readShippedTemplate(template._maintenanceWindowFilePath).settings as Array<
      Record<string, unknown>
    >;
    expect(body.settings).toEqual(shippedSettings.map(({ id: _id, ...setting }) => setting));
    expect(context.cachedSettingsCatalogPolicies).toEqual([{ id: "new-id", name: template.name, description: "" }]);
  });

  it.each(["Weekly", "Monthly"] as const)(
    "sends the setting template references in the %s create body",
    async (kind) => {
      const templates = await loadTemplates();
      const client = createClient();

      const result = await executeSettingsCatalogCategoryTask(createTask(findLoaded(templates, kind)), createContext(client));

      expect(result.success).toBe(true);
      expect(client.post).toHaveBeenCalledTimes(1);
      const [endpoint, body] = client.post.mock.calls[0];
      expect(endpoint).toBe(ENDPOINT);
      expectTemplateReferences(body.settings);
    }
  );

  it("writes nothing in preview mode, including full queue execution", async () => {
    serveShippedTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["maintenanceWindows"], "create");
    expect(tasks).toHaveLength(2);

    const results = await executeTasks(tasks, createContext(client, { isPreview: true, cachedSettingsCatalogPolicies: undefined }));

    expect(results).toHaveLength(2);
    expect(results.every((result) => result.success && !result.skipped)).toBe(true);
    expect(client.getCollection).toHaveBeenCalledWith(
      "/deviceManagement/configurationPolicies?$select=id,name,description"
    );
    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("skips a policy that already exists in the tenant", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Monthly");
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template),
      createContext(client, { cachedSettingsCatalogPolicies: [{ id: "old", name: template.name, description: "" }] })
    );

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it.each([false, true])("blocks a template with an unfilled placeholder (preview: %s)", async (isPreview) => {
    const templates = await loadTemplates();
    const base = findLoaded(templates, "Weekly");
    const template: MaintenanceWindowTemplate = {
      ...base,
      settings: [
        {
          "@odata.type": "#microsoft.graph.deviceManagementConfigurationSetting",
          settingInstance: {
            "@odata.type": "#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance",
            settingDefinitionId: "device_vendor_msft_maintenancewindows_startdate",
            simpleSettingValue: {
              "@odata.type": "#microsoft.graph.deviceManagementConfigurationStringSettingValue",
              value: "REPLACE_START_DATE",
            },
          },
        },
      ],
    };
    cacheTemplates("maintenanceWindows", [template]);
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template),
      createContext(client, { isPreview })
    );

    expect(result).toMatchObject({ success: false, skipped: true, skipKind: "blocked" });
    expect(result.error).toMatch(/placeholder/i);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails when the template is not loaded", async () => {
    const client = createClient();
    const task: HydrationTask = {
      id: "x",
      category: "maintenanceWindows",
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
      createTask(findLoaded(templates, "Weekly")),
      createContext(client, { cachedSettingsCatalogPolicies: undefined })
    );

    expect(result.success).toBe(false);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("finds a template by file path or by name", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Monthly");

    expect(
      findSettingsCatalogCategoryTemplate("maintenanceWindows", {
        ...createTask(template),
        itemName: "other",
        templatePath: template._maintenanceWindowFilePath,
      })
    ).toBe(template);
    expect(findSettingsCatalogCategoryTemplate("maintenanceWindows", createTask(template))).toBe(template);
  });
});

describe("executeMaintenanceWindowTask (delete)", () => {
  function deleteClient(tenantPolicy: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}`) return tenantPolicy;
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit policy from the Settings Catalog endpoint", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Weekly");
    const tenantPolicy = { id: "pol-1", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, { operationMode: "delete", cachedSettingsCatalogPolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${ENDPOINT}/pol-1`, "beta");
  });

  it("does not delete a policy without the hydration marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Weekly");
    const tenantPolicy = { id: "pol-2", name: template.name, description: "Created by an admin" };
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
    const template = findLoaded(templates, "Monthly");
    const tenantPolicy = { id: "pol-3", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy, [{ id: "assignment" }]);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, { operationMode: "delete", cachedSettingsCatalogPolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });
});
