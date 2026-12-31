/**
 * The bundled "Require compliant device" and "Require app protection policy" Conditional
 * Access templates match module PR #182: they load from public/IntuneTemplates, need only
 * Premium P1, send no Graph write in Preview mode, and are always created disabled.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { policyRequiresPremiumP2 } from "@/lib/graph/conditionalAccessP2";
import { CONDITIONAL_ACCESS_POLICIES_ENDPOINT } from "@/lib/graph/conditionalAccess";
import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, fetchConditionalAccessPolicies } from "@/lib/templates/loader";
import { IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";
import templateCatalog from "@/templates/generated/templateCatalog.json";

const DIRECTORY_SYNC_ROLE_ID = "d29b2b05-8046-44ba-8758-1e26182fcf32";
const COMPLIANT_DEVICE_FILE = "ConditionalAccess/Require compliant device.json";
const APP_PROTECTION_FILE = "ConditionalAccess/Require app protection policy.json";
const COMPLIANT_DEVICE = `${IMPORT_PREFIX}Require compliant device`;
const APP_PROTECTION = `${IMPORT_PREFIX}Require app protection policy`;
const NEW_POLICIES = [COMPLIANT_DEVICE, APP_PROTECTION];

type CaTemplate = {
  displayName: string;
  state?: string;
  conditions: {
    userRiskLevels: string[];
    signInRiskLevels: string[];
    servicePrincipalRiskLevels: string[];
    clientAppTypes: string[];
    platforms: { includePlatforms: string[] } | null;
    applications: { includeApplications: string[] };
    users: { includeUsers: string[]; excludeRoles: string[] };
  };
  grantControls: { operator: string; builtInControls: string[] };
};

function readTemplate(file: string): CaTemplate {
  return JSON.parse(readFileSync(path.join(process.cwd(), "public/IntuneTemplates", file), "utf8").replace(/^\uFEFF/, ""));
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn(),
    batch: vi.fn(async (requests: Array<{ id: string; method: string; url: string; body: unknown }>) => ({
      responses: requests.map((request) => ({ id: request.id, status: 201, body: { id: `created-${request.id}` } })),
    })),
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
    hasConditionalAccessLicense: true,
    hasPremiumP2License: false,
  };
}

async function buildNewPolicyTasks() {
  return buildTaskQueueAsync(["conditionalAccess"], "create", {
    categorySelections: { conditionalAccess: { selectedItems: NEW_POLICIES } },
  });
}

describe("Conditional Access compliant device and app protection templates", () => {
  beforeEach(() => {
    clearCategoryCache("conditionalAccess");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response(readFileSync(path.join(process.cwd(), "public", decodeURIComponent(url)))))
    );
  });

  afterEach(() => {
    clearCategoryCache("conditionalAccess");
    vi.unstubAllGlobals();
  });

  it("bundles both templates in the catalog", () => {
    expect(templateCatalog.conditionalAccess).toContain(COMPLIANT_DEVICE_FILE);
    expect(templateCatalog.conditionalAccess).toContain(APP_PROTECTION_FILE);
    expect(templateCatalog.conditionalAccess).toHaveLength(22);
  });

  it("defines Require compliant device for all users with the compliantDevice grant", () => {
    const template = readTemplate(COMPLIANT_DEVICE_FILE);

    expect(template.displayName).toBe("Require compliant device");
    expect(template.state ?? "disabled").toBe("disabled");
    expect(template.conditions.users.includeUsers).toEqual(["All"]);
    expect(template.conditions.users.excludeRoles).toContain(DIRECTORY_SYNC_ROLE_ID);
    expect(template.conditions.applications.includeApplications).toEqual(["All"]);
    expect(template.conditions.clientAppTypes).toEqual(["all"]);
    expect(template.grantControls).toMatchObject({ operator: "OR", builtInControls: ["compliantDevice"] });
    expect(policyRequiresPremiumP2(template)).toBe(false);
  });

  it("defines Require app protection policy for iOS and Android with the compliantApplication grant", () => {
    const template = readTemplate(APP_PROTECTION_FILE);

    expect(template.displayName).toBe("Require app protection policy");
    expect(template.state ?? "disabled").toBe("disabled");
    expect(template.conditions.users.includeUsers).toEqual(["All"]);
    expect(template.conditions.users.excludeRoles).toContain(DIRECTORY_SYNC_ROLE_ID);
    expect(template.conditions.applications.includeApplications).toEqual(["All"]);
    expect(template.conditions.platforms?.includePlatforms).toEqual(["android", "iOS"]);
    expect(template.conditions.clientAppTypes).toEqual(["browser", "mobileAppsAndDesktopClients"]);
    expect(template.grantControls).toMatchObject({ operator: "OR", builtInControls: ["compliantApplication"] });
    expect(template.grantControls.builtInControls).not.toContain("approvedApplication");
    expect(policyRequiresPremiumP2(template)).toBe(false);
  });

  it("loads both templates with prefixed names in the disabled state", async () => {
    const policies = await fetchConditionalAccessPolicies();
    const loaded = policies.filter((policy) => NEW_POLICIES.includes(policy.displayName));

    expect(loaded.map((policy) => policy.displayName).sort()).toEqual([...NEW_POLICIES].sort());
    expect(loaded.every((policy) => policy.state === "disabled")).toBe(true);
  });

  it("previews both policies without a tenant write, even without Premium P2", async () => {
    const tasks = await buildNewPolicyTasks();
    expect(tasks.map((task) => task.itemName).sort()).toEqual([...NEW_POLICIES].sort());
    const client = createClient();

    const results = await executeTasks(tasks, createContext(client, true));

    expect(results).toHaveLength(2);
    expect(results.every((result) => result.success && !result.skipped)).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.batch).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("creates both policies in the disabled state with their grant controls", async () => {
    const tasks = await buildNewPolicyTasks();
    const client = createClient();

    const results = await executeTasks(tasks, createContext(client, false));

    expect(results.every((result) => result.success && !result.skipped)).toBe(true);
    const bodies = client.batch.mock.calls
      .flatMap(([requests]) => requests)
      .filter((request) => request.method === "POST" && request.url === CONDITIONAL_ACCESS_POLICIES_ENDPOINT)
      .map((request) => request.body as { displayName: string; state: string; grantControls: { builtInControls: string[] } });
    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => body.state === "disabled")).toBe(true);

    const grantFor = (name: string) =>
      bodies.find((body) => body.displayName.startsWith(name))?.grantControls.builtInControls;
    expect(grantFor(COMPLIANT_DEVICE)).toEqual(["compliantDevice"]);
    expect(grantFor(APP_PROTECTION)).toEqual(["compliantApplication"]);
  });
});
