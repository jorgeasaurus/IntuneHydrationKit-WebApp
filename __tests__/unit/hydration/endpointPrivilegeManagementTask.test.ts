// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import {
  executeSettingsCatalogCategoryTask,
  findSettingsCatalogCategoryTemplate,
} from "@/lib/hydration/taskExecutors/settingsCatalogCategoryTask";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import { findTemplatePlaceholders } from "@/lib/hydration/templatePlaceholders";
import { LICENSE_SKIP_REASONS, getLicenseSkipReason } from "@/lib/hydration/utils";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchEndpointPrivilegeManagementPolicies,
  type EndpointPrivilegeManagementTemplate,
} from "@/lib/templates/loader";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/configurationPolicies";
const SETTINGS_TEMPLATE_ID = "e7dcaba4-959b-46ed-88f0-16ba39b14fd8_1";
const RULES_TEMPLATE_ID = "cff02aad-51b1-498d-83ad-81161a393f56_1";
const SETTINGS_NAME = "Win - EPM - Elevation Settings - Deny Unmanaged Elevations";
const RULES_NAME = "Win - EPM - Elevation Rules - User Confirmed Elevation";
const RULE_PREFIX = "device_vendor_msft_policy_privilegemanagement_elevationrules_{elevationrulename}";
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

function findLoaded(
  templates: EndpointPrivilegeManagementTemplate[],
  kind: "Settings" | "Rules"
): EndpointPrivilegeManagementTemplate {
  const expected = kind === "Settings" ? SETTINGS_NAME : RULES_NAME;
  const template = templates.find((item) => item.name.includes(expected));
  if (!template) throw new Error(`No ${kind} EPM template`);
  return template;
}

function createTask(
  template: EndpointPrivilegeManagementTemplate,
  operation: HydrationTask["operation"] = "create"
): HydrationTask {
  return {
    id: `epm-${template.name}`,
    category: "endpointPrivilegeManagement",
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
    hasEndpointPrivilegeManagementLicense: true,
    ...overrides,
  };
}

async function loadTemplates(): Promise<EndpointPrivilegeManagementTemplate[]> {
  serveShippedTemplates();
  const templates = await fetchEndpointPrivilegeManagementPolicies();
  cacheTemplates("endpointPrivilegeManagement", templates);
  return templates;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  clearCategoryCache("endpointPrivilegeManagement");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Endpoint Privilege Management templates", () => {
  it("bundles an elevation settings and an elevation rules template in the WINDOWS settings catalog folder", () => {
    const names = templateCatalog.endpointPrivilegeManagement.map((file) => readShippedTemplate(file).name);
    expect(names.toSorted()).toEqual([RULES_NAME, SETTINGS_NAME]);
    for (const file of templateCatalog.endpointPrivilegeManagement) {
      expect(file).toMatch(/^EndpointPrivilegeManagement\/WINDOWS\/IntuneManagement\/SettingsCatalog\/.+\.json$/);
    }
  });

  it("ships least-privilege elevation settings that enable EPM and deny unmanaged elevations", () => {
    const file = templateCatalog.endpointPrivilegeManagement.find((entry) => entry.includes(SETTINGS_NAME));
    expect(file).toBeDefined();
    const template = readShippedTemplate(file!);

    expect(template["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
    expect(template.name).toBe(SETTINGS_NAME);
    expect(template.platforms).toBe("windows10");
    expect(template.technologies).toBe("mdm,endpointPrivilegeManagement");
    expect(template.roleScopeTagIds).toEqual(["0"]);
    expect(template).not.toHaveProperty("assignments");
    expect(template.templateReference).toMatchObject({
      templateId: SETTINGS_TEMPLATE_ID,
      templateFamily: "endpointSecurityEndpointPrivilegeManagement",
    });
    expect(findTemplatePlaceholders(template)).toEqual([]);

    const settings = template.settings as Array<{ settingInstance: Record<string, unknown> }>;
    expect(settings).toHaveLength(1);
    const instance = settings[0].settingInstance;
    expect(instance.settingDefinitionId).toBe("device_vendor_msft_policy_elevationclientsettings_enableepm");
    const choiceValue = instance.choiceSettingValue as {
      value: string;
      children: Array<{ settingDefinitionId: string; choiceSettingValue: { value: string; children: unknown[] } }>;
    };
    expect(choiceValue.value).toBe("device_vendor_msft_policy_elevationclientsettings_enableepm_1");

    const byId = Object.fromEntries(choiceValue.children.map((child) => [child.settingDefinitionId, child]));
    expect(byId["device_vendor_msft_policy_elevationclientsettings_defaultelevationresponse"].choiceSettingValue.value).toBe(
      "device_vendor_msft_policy_elevationclientsettings_defaultelevationresponse_0"
    );
    expect(
      byId["device_vendor_msft_policy_elevationclientsettings_defaultelevationresponse"].choiceSettingValue.children
    ).toEqual([]);
    expect(byId["device_vendor_msft_policy_elevationclientsettings_senddata"].choiceSettingValue.value).toBe(
      "device_vendor_msft_policy_elevationclientsettings_senddata_1"
    );
  });

  it("ships one user-confirmed elevation rule with placeholders and no automatic elevation", () => {
    const file = templateCatalog.endpointPrivilegeManagement.find((entry) => entry.includes(RULES_NAME));
    expect(file).toBeDefined();
    const raw = readShippedRaw(file!);
    const template = JSON.parse(raw) as Record<string, unknown>;

    expect(template["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
    expect(template.name).toBe(RULES_NAME);
    expect(template.platforms).toBe("windows10");
    expect(template.technologies).toBe("endpointPrivilegeManagement");
    expect(template.roleScopeTagIds).toEqual(["0"]);
    expect(template).not.toHaveProperty("assignments");
    expect(template.templateReference).toMatchObject({
      templateId: RULES_TEMPLATE_ID,
      templateFamily: "endpointSecurityEndpointPrivilegeManagement",
    });
    expect(findTemplatePlaceholders(template)).toEqual(["REPLACE_FILE_NAME", "REPLACE_FILE_SHA256_HASH"]);
    expect(raw).not.toMatch(/_automatic"/);

    const settings = template.settings as Array<{ settingInstance: Record<string, unknown> }>;
    expect(settings).toHaveLength(1);
    const instance = settings[0].settingInstance;
    expect(instance.settingDefinitionId).toBe(RULE_PREFIX);
    const groups = instance.groupSettingCollectionValue as Array<{
      children: Array<Record<string, unknown>>;
    }>;
    expect(groups).toHaveLength(1);
    const byId = Object.fromEntries(groups[0].children.map((child) => [String(child.settingDefinitionId), child]));
    const ruleType = byId[`${RULE_PREFIX}_ruletype`].choiceSettingValue as {
      value: string;
      children: Array<{ choiceSettingCollectionValue: Array<{ value: string }> }>;
    };
    expect(ruleType.value).toBe(`${RULE_PREFIX}_self`);
    expect(ruleType.children[0].choiceSettingCollectionValue.map((entry) => entry.value)).toEqual([
      `${RULE_PREFIX}_ruletype_validation_0`,
      `${RULE_PREFIX}_ruletype_validation_1`,
    ]);
    expect(
      (byId[`${RULE_PREFIX}_childprocessbehavior`].choiceSettingValue as { value: string }).value
    ).toBe(`${RULE_PREFIX}_allowrunelevatedrulerequired`);
  });
});

describe("executeEndpointPrivilegeManagementTask (create)", () => {
  it("creates the elevation settings policy unassigned with templateReference, kit name, and marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Settings");
    const client = createClient();
    const context = createContext(client);

    const result = await executeSettingsCatalogCategoryTask(createTask(template), context);

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toMatchObject({
      name: `[IHD] ${SETTINGS_NAME}`,
      description: template.description,
      platforms: "windows10",
      technologies: "mdm,endpointPrivilegeManagement",
      roleScopeTagIds: ["0"],
      templateReference: { templateId: SETTINGS_TEMPLATE_ID },
    });
    expect(body.description).toContain("Imported by Intune Hydration Kit");
    expect(body).not.toHaveProperty("_endpointPrivilegeManagementFilePath");
    expect(body).not.toHaveProperty("displayName");
    expect(body).not.toHaveProperty("assignments");

    const shippedSettings = readShippedTemplate(template._endpointPrivilegeManagementFilePath).settings as Array<
      Record<string, unknown>
    >;
    expect(body.settings).toEqual(shippedSettings.map(({ id: _id, ...setting }) => setting));
    expect(context.cachedSettingsCatalogPolicies).toEqual([{ id: "new-id", name: template.name, description: "" }]);
  });

  it.each([false, true])(
    "blocks the elevation rules template with unfilled placeholders without writes (preview: %s)",
    async (isPreview) => {
      const templates = await loadTemplates();
      const template = findLoaded(templates, "Rules");
      const client = createClient();

      const result = await executeSettingsCatalogCategoryTask(
        createTask(template),
        createContext(client, { isPreview })
      );

      expect(result).toMatchObject({
        success: false,
        skipped: true,
        skipKind: "blocked",
        error: "Requires customization: unfilled placeholder(s): REPLACE_FILE_NAME, REPLACE_FILE_SHA256_HASH",
      });
      expect(client.post).not.toHaveBeenCalled();
    }
  );

  it("creates the elevation rules policy unassigned once placeholders are filled in", async () => {
    const templates = await loadTemplates();
    const base = findLoaded(templates, "Rules");
    const customized = JSON.parse(
      JSON.stringify(base)
        .replaceAll("REPLACE_FILE_NAME", "approved-tool.exe")
        .replaceAll("REPLACE_FILE_SHA256_HASH", "a".repeat(64))
    ) as EndpointPrivilegeManagementTemplate;
    cacheTemplates("endpointPrivilegeManagement", [customized]);
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(createTask(customized), createContext(client));

    expect(result).toMatchObject({ success: true, skipped: false, createdId: "new-id" });
    expect(client.post).toHaveBeenCalledTimes(1);
    const [endpoint, body] = client.post.mock.calls[0];
    expect(endpoint).toBe(ENDPOINT);
    expect(body).toMatchObject({
      name: `[IHD] ${RULES_NAME}`,
      platforms: "windows10",
      technologies: "endpointPrivilegeManagement",
      roleScopeTagIds: ["0"],
      templateReference: { templateId: RULES_TEMPLATE_ID },
    });
    expect(body).not.toHaveProperty("assignments");
    const sentInstance = (body.settings as Array<{ settingInstance: Record<string, unknown> }>)[0].settingInstance;
    expect(sentInstance.settingInstanceTemplateReference).toEqual({
      settingInstanceTemplateId: "ee3d2e5f-6b3d-4cb1-af9b-37b02d3dbae2",
    });
  });

  it("writes nothing in preview mode during full queue execution when licensed", async () => {
    serveShippedTemplates();
    const client = createClient();

    const tasks = await buildTaskQueueAsync(["endpointPrivilegeManagement"], "create");
    expect(tasks).toHaveLength(2);

    const results = await executeTasks(
      tasks,
      createContext(client, {
        isPreview: true,
        hasEndpointPrivilegeManagementLicense: true,
        cachedSettingsCatalogPolicies: undefined,
      })
    );

    expect(results).toHaveLength(2);
    const settingsResult = results.find((result) => result.task.itemName.includes(SETTINGS_NAME));
    const rulesResult = results.find((result) => result.task.itemName.includes(RULES_NAME));
    expect(settingsResult).toMatchObject({ success: true, skipped: false });
    expect(rulesResult).toMatchObject({
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: "Requires customization: unfilled placeholder(s): REPLACE_FILE_NAME, REPLACE_FILE_SHA256_HASH",
    });
    expect(client.getCollection).toHaveBeenCalledWith(
      "/deviceManagement/configurationPolicies?$select=id,name,description"
    );
    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("skips a policy that already exists in the tenant", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Settings");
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
      category: "endpointPrivilegeManagement",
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
      createTask(findLoaded(templates, "Settings")),
      createContext(client, { cachedSettingsCatalogPolicies: undefined })
    );

    expect(result.success).toBe(false);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("finds a template by file path or by name", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Rules");

    expect(
      findSettingsCatalogCategoryTemplate("endpointPrivilegeManagement", {
        ...createTask(template),
        itemName: "other",
        templatePath: template._endpointPrivilegeManagementFilePath,
      })
    ).toBe(template);
    expect(findSettingsCatalogCategoryTemplate("endpointPrivilegeManagement", createTask(template))).toBe(template);
  });
});

describe("Endpoint Privilege Management license gating", () => {
  it("skips creates without the license and never gates deletes", async () => {
    const templates = await loadTemplates();
    const settingsTemplate = findLoaded(templates, "Settings");
    const context = createContext(createClient(), { hasEndpointPrivilegeManagementLicense: false });

    expect(LICENSE_SKIP_REASONS.endpointPrivilegeManagement).toBe(
      "Missing Endpoint Privilege Management license (requires the Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5)"
    );
    expect(getLicenseSkipReason(createTask(settingsTemplate), context)).toBe(
      LICENSE_SKIP_REASONS.endpointPrivilegeManagement
    );
    expect(getLicenseSkipReason(createTask(settingsTemplate, "delete"), context)).toBeUndefined();
    expect(
      getLicenseSkipReason(createTask(settingsTemplate), { ...context, hasEndpointPrivilegeManagementLicense: true })
    ).toBeUndefined();
    // When the license check did not run or failed, creates are allowed (matching the module).
    expect(
      getLicenseSkipReason(createTask(settingsTemplate), {
        ...context,
        hasEndpointPrivilegeManagementLicense: undefined,
      })
    ).toBeUndefined();
  });

  it.each([false, true])(
    "skips every EPM create task with the license reason and writes nothing when license is missing (preview: %s)",
    async (isPreview) => {
      serveShippedTemplates();
      const client = createClient();
      const tasks = await buildTaskQueueAsync(["endpointPrivilegeManagement"], "create");

      const results = await executeTasks(
        tasks,
        createContext(client, {
          isPreview,
          hasEndpointPrivilegeManagementLicense: false,
        })
      );

      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(result).toMatchObject({
          skipped: true,
          skipKind: "blocked",
          error: LICENSE_SKIP_REASONS.endpointPrivilegeManagement,
        });
      }
      expect(tasks.map((task) => task.status)).toEqual(["skipped", "skipped"]);
      expect(client.post).not.toHaveBeenCalled();
      expect(client.patch).not.toHaveBeenCalled();
      expect(client.delete).not.toHaveBeenCalled();
    }
  );

  it("blocks direct executor creates when license is missing", async () => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, "Settings")),
      createContext(client, { hasEndpointPrivilegeManagementLicense: false })
    );

    expect(result).toMatchObject({
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: LICENSE_SKIP_REASONS.endpointPrivilegeManagement,
    });
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe("executeEndpointPrivilegeManagementTask (delete)", () => {
  function deleteClient(tenantPolicy: Record<string, unknown>, assignments: unknown[] = []) {
    const client = createClient();
    client.get.mockImplementation(async (endpoint: string) => {
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}`) return tenantPolicy;
      if (endpoint === `${ENDPOINT}/${tenantPolicy.id}/assignments`) return { value: assignments };
      throw new Error(`Unexpected read ${endpoint}`);
    });
    return client;
  }

  it("deletes an unassigned kit EPM policy even when the EPM license is missing", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Settings");
    const tenantPolicy = { id: "epm-1", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, {
        operationMode: "delete",
        hasEndpointPrivilegeManagementLicense: false,
        cachedSettingsCatalogPolicies: [tenantPolicy],
      })
    );

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(client.delete).toHaveBeenCalledWith(`${ENDPOINT}/epm-1`, "beta");
  });

  it("does not delete a policy without the hydration marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "Settings");
    const tenantPolicy = { id: "epm-2", name: template.name, description: "Created by an admin" };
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
    const template = findLoaded(templates, "Rules");
    const tenantPolicy = { id: "epm-3", name: template.name, description: addHydrationMarker("") };
    const client = deleteClient(tenantPolicy, [{ id: "assignment" }]);

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template, "delete"),
      createContext(client, { operationMode: "delete", cachedSettingsCatalogPolicies: [tenantPolicy] })
    );

    expect(result).toMatchObject({ success: false, skipped: true });
    expect(client.delete).not.toHaveBeenCalled();
  });
});
