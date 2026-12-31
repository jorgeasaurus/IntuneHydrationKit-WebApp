/**
 * The bundled compliance warning notification templates (First, Second, and Final
 * Alert) load from public/IntuneTemplates/Notifications, follow the First-Warning
 * schema, queue for create and delete, and send no Graph request in Preview mode.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, fetchNotificationTemplates } from "@/lib/templates/loader";
import { IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";

const ENDPOINT = "/deviceManagement/notificationMessageTemplates";
const WARNING_NAMES = ["First Alert", "Second Alert", "Final Alert"].map((name) => `${IMPORT_PREFIX}${name}`);

function readPublicJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(process.cwd(), "public", relativePath), "utf8").replace(/^\uFEFF/, ""));
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn(async (endpoint: string, body: { displayName?: string }) =>
      endpoint === ENDPOINT ? { id: `id-${body.displayName}`, displayName: body.displayName } : { id: "message-id" }
    ),
    delete: vi.fn(),
    patch: vi.fn(),
  };
}

function createContext(client: ReturnType<typeof createClient>, isPreview: boolean): ExecutionContext {
  return {
    client: client as unknown as ExecutionContext["client"],
    operationMode: "create",
    isPreview,
    stopOnFirstError: false,
  };
}

describe("compliance warning notification templates", () => {
  beforeEach(() => {
    clearCategoryCache("notification");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response(readFileSync(path.join(process.cwd(), "public", decodeURIComponent(url)))))
    );
  });

  afterEach(() => {
    clearCategoryCache("notification");
    vi.unstubAllGlobals();
  });

  it("bundles First, Second, and Final warnings with the First-Warning schema", () => {
    expect(templateCatalog.notification).toEqual([
      "Notifications/Final-Warning.json",
      "Notifications/First-Warning.json",
      "Notifications/Second-Warning.json",
    ]);

    const first = readPublicJson("IntuneTemplates/Notifications/First-Warning.json");
    for (const file of templateCatalog.notification) {
      const template = readPublicJson(`IntuneTemplates/${file}`);
      expect(Object.keys(template).sort()).toEqual(Object.keys(first).sort());
      expect(template.brandingOptions).toBe(first.brandingOptions);
      expect(template.roleScopeTagIds).toEqual(["0"]);

      const messages = template.localizedMessages as Array<Record<string, unknown>>;
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ isDefault: true, locale: "en-US" });
      expect(messages[0].subject).toEqual(expect.any(String));
      expect(messages[0].messageTemplate).toEqual(expect.any(String));
    }
  });

  it("loads the three templates with unique prefixed display names", async () => {
    const templates = await fetchNotificationTemplates();
    const names = templates.map((template) => template.displayName);

    expect([...names].sort()).toEqual([...WARNING_NAMES].sort());
    expect(new Set(names).size).toBe(names.length);
  });

  it("queues a create and a delete task for each warning", async () => {
    const createTasks = await buildTaskQueueAsync(["notification"], "create");
    expect(createTasks.map((task) => task.itemName).sort()).toEqual([...WARNING_NAMES].sort());

    const deleteTasks = await buildTaskQueueAsync(["notification"], "delete", {
      categorySelections: { notification: { selectedItems: WARNING_NAMES } },
    });
    expect(deleteTasks.map((task) => task.itemName).sort()).toEqual([...WARNING_NAMES].sort());
    expect(deleteTasks.every((task) => task.operation === "delete")).toBe(true);
  });

  it("previews every warning without a tenant write", async () => {
    const tasks = await buildTaskQueueAsync(["notification"], "create");
    const client = createClient();

    const results = await executeTasks(tasks, createContext(client, true));

    expect(results).toHaveLength(3);
    expect(results.every((result) => result.success && !result.skipped)).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("creates each warning, then its localized message", async () => {
    const tasks = await buildTaskQueueAsync(["notification"], "create");
    const client = createClient();

    const results = await executeTasks(tasks, createContext(client, false));

    expect(results.every((result) => result.success)).toBe(true);
    const templateBodies = client.post.mock.calls.filter(([endpoint]) => endpoint === ENDPOINT).map(([, body]) => body);
    expect(templateBodies.map((body) => body.displayName).sort()).toEqual([...WARNING_NAMES].sort());
    expect(templateBodies.every((body) => !("localizedMessages" in body))).toBe(true);
    for (const name of WARNING_NAMES) {
      expect(client.post).toHaveBeenCalledWith(
        `${ENDPOINT}/id-${name}/localizedNotificationMessages`,
        expect.objectContaining({ isDefault: true, locale: "en-US" })
      );
    }
  });
});
