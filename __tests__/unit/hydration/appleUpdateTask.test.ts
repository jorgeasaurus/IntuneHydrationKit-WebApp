// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  executeSettingsCatalogCategoryTask,
  findSettingsCatalogCategoryTemplate,
} from "@/lib/hydration/taskExecutors/settingsCatalogCategoryTask";
import { findTemplatePlaceholders } from "@/lib/hydration/templatePlaceholders";
import { cacheTemplates, clearCategoryCache, fetchAppleUpdatePolicies, type AppleUpdateTemplate } from "@/lib/templates/loader";
import { addHydrationMarker } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const ENDPOINT = "/deviceManagement/configurationPolicies";
const TEMPLATES_DIR = path.join(process.cwd(), "public/IntuneTemplates");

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

function findLoaded(templates: AppleUpdateTemplate[], platform: string, kind: "Latest" | "Targeted") {
  const template = templates.find((item) => item.platforms === platform && item.name.includes(`Enforce ${kind}`));
  if (!template) throw new Error(`No ${platform} ${kind} template`);
  return template;
}

function createTask(template: AppleUpdateTemplate, operation: HydrationTask["operation"] = "create"): HydrationTask {
  return { id: `apple-${template.name}`, category: "appleUpdates", operation, itemName: template.name, status: "pending" };
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn<(endpoint: string, body: Record<string, unknown>) => Promise<{ id: string }>>(async () => ({ id: "new-id" })),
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

async function loadTemplates(): Promise<AppleUpdateTemplate[]> {
  serveShippedTemplates();
  const templates = await fetchAppleUpdatePolicies();
  cacheTemplates("appleUpdates", templates);
  return templates;
}

afterEach(() => {
  clearCategoryCache("appleUpdates");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shipped Apple software update templates", () => {
  it("has a latest version and a targeted version template for macOS and iOS/iPadOS", () => {
    const names = templateCatalog.appleUpdates.map((file) => readShippedTemplate(file).name);
    expect(names.toSorted()).toEqual([
      "iOS - Software Update - DDM Enforce Latest Version",
      "iOS - Software Update - DDM Enforce Targeted Version",
      "macOS - Software Update - DDM Enforce Latest Version",
      "macOS - Software Update - DDM Enforce Targeted Version",
    ]);
  });

  it.each(templateCatalog.appleUpdates)("%s is a DDM Settings Catalog policy for its platform folder", (file) => {
    const template = readShippedTemplate(file);
    const platform = file.split("/")[1] === "MACOS" ? "macOS" : "iOS";

    expect(template["@odata.type"]).toBe("#microsoft.graph.deviceManagementConfigurationPolicy");
    expect(template.platforms).toBe(platform);
    expect(template.technologies).toBe("mdm,appleRemoteManagement");
    expect(template.roleScopeTagIds).toEqual(["0"]);
    // No legacy MDM softwareupdate payload (com.apple.softwareupdate), which Apple retired.
    expect(JSON.stringify(template.settings)).not.toContain("com.apple.softwareupdate");
  });

  it("needs admin input only for the targeted version templates", () => {
    for (const file of templateCatalog.appleUpdates) {
      const template = readShippedTemplate(file);
      const placeholders = findTemplatePlaceholders(template);
      if (String(template.name).includes("Targeted")) expect(placeholders.length).toBeGreaterThan(0);
      else expect(placeholders).toEqual([]);
    }
  });
});

describe("executeAppleUpdateTask (create)", () => {
  it("creates the latest version policy as a Settings Catalog policy with the kit name and marker", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "macOS", "Latest");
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
      platforms: "macOS",
      technologies: "mdm,appleRemoteManagement",
      roleScopeTagIds: ["0"],
    });
    expect(body.name).toMatch(/^\[IHD\] macOS - Software Update/);
    expect(body).not.toHaveProperty("_appleUpdateFilePath");
    expect(body).not.toHaveProperty("displayName");
    // The cleaner removes the setting index ("id"); every setting instance is kept.
    const shippedSettings = readShippedTemplate(template._appleUpdateFilePath).settings as Array<Record<string, unknown>>;
    expect(body.settings).toEqual(shippedSettings.map(({ id: _id, ...setting }) => setting));
    expect(context.cachedSettingsCatalogPolicies).toEqual([{ id: "new-id", name: template.name, description: "" }]);
  });

  it("writes nothing in preview mode", async () => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, "iOS", "Latest")),
      createContext(client, { isPreview: true })
    );

    expect(result).toEqual({ task: expect.anything(), success: true, skipped: false });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("skips a policy that already exists in the tenant", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "iOS", "Latest");
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(template),
      createContext(client, { cachedSettingsCatalogPolicies: [{ id: "old", name: template.name, description: "" }] })
    );

    expect(result).toMatchObject({ success: true, skipped: true, skipKind: "noOp", error: "Already exists" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it.each([false, true])("blocks the targeted version template until it is customized (preview: %s)", async (isPreview) => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, "macOS", "Targeted")),
      createContext(client, { isPreview })
    );

    expect(result).toMatchObject({ success: false, skipped: true, skipKind: "blocked" });
    expect(result.error).toMatch(/placeholder/i);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails when the template is not loaded", async () => {
    const client = createClient();
    const task: HydrationTask = { id: "x", category: "appleUpdates", operation: "create", itemName: "Missing", status: "pending" };

    const result = await executeSettingsCatalogCategoryTask(task, createContext(client));

    expect(result).toMatchObject({ success: false, skipped: false, error: "Template not found" });
    expect(client.post).not.toHaveBeenCalled();
  });

  it("fails without a create when the Settings Catalog list was not loaded", async () => {
    const templates = await loadTemplates();
    const client = createClient();

    const result = await executeSettingsCatalogCategoryTask(
      createTask(findLoaded(templates, "macOS", "Latest")),
      createContext(client, { cachedSettingsCatalogPolicies: undefined })
    );

    expect(result.success).toBe(false);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("finds a template by file path or by name", async () => {
    const templates = await loadTemplates();
    const template = findLoaded(templates, "iOS", "Targeted");

    expect(findSettingsCatalogCategoryTemplate("appleUpdates", { ...createTask(template), itemName: "other", templatePath: template._appleUpdateFilePath })).toBe(template);
    expect(findSettingsCatalogCategoryTemplate("appleUpdates", createTask(template))).toBe(template);
  });
});

describe("executeAppleUpdateTask (delete)", () => {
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
    const template = findLoaded(templates, "macOS", "Latest");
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
    const template = findLoaded(templates, "macOS", "Latest");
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
    const template = findLoaded(templates, "iOS", "Latest");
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
