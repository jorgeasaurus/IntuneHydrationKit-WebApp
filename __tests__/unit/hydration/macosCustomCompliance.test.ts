/**
 * The bundled macOS Custom Compliance template loads from public/IntuneTemplates/Compliance,
 * creates its Bash discovery script with platform macOS before the policy, sends no Graph
 * request in Preview mode, and queues the script for delete after the policy in a strict
 * prefix run.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGraphClient } from "@/lib/graph/client";
import { createCompliancePolicy } from "@/lib/graph/compliance";
import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, fetchCompliancePolicies } from "@/lib/templates/loader";
import { installPublicFileFetch } from "@/lib/templates/serverCatalog";
import { HYDRATION_MARKER, IMPORT_PREFIX, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import { createFakeGraphTenant } from "@/scripts/smoke/fakeGraph";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import type { CompliancePolicy } from "@/types/graph";
import type { HydrationTask, OperationMode } from "@/types/hydration";

const FILE = "Compliance/macOS-Custom-Compliance.json";
const SCRIPTS = "/deviceManagement/deviceComplianceScripts";
const POLICIES = "/deviceManagement/deviceCompliancePolicies";
const POLICY_NAME = "macOS Custom Compliance";
const SCRIPT_NAME = "macOS Custom Compliance Script";
const SETTING_NAMES = ["FileVaultEnabled", "FirewallEnabled", "GatekeeperEnabled", "SIPEnabled"];

interface ScriptDefinition {
  displayName: string;
  platform: string;
  detectionScriptContentBase64: string;
  rules: { Rules: Array<{ SettingName: string; Operator: string; DataType: string; Operand: string }> };
}

function readTemplate(): CompliancePolicy & { deviceCompliancePolicyScriptDefinition: ScriptDefinition } {
  return JSON.parse(readFileSync(path.join(process.cwd(), "public/IntuneTemplates", FILE), "utf8").replace(/^\uFEFF/, ""));
}

function createClient() {
  return {
    get: vi.fn(),
    getCollection: vi.fn().mockResolvedValue([]),
    post: vi.fn(async (endpoint: string, body: { displayName?: string }) =>
      endpoint === SCRIPTS ? { id: "script-1", displayName: body.displayName } : { ...body, id: "policy-1" }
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

describe("macOS Custom Compliance template", () => {
  const resets: Array<() => void> = [];

  beforeEach(() => {
    clearCategoryCache("compliance");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response(readFileSync(path.join(process.cwd(), "public", decodeURIComponent(url)))))
    );
  });

  afterEach(() => {
    for (const reset of resets.splice(0).toReversed()) reset();
    clearCategoryCache("compliance");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is bundled as a macOS compliance policy with a macOS discovery script", () => {
    expect(templateCatalog.compliance).toContain(FILE);

    const template = readTemplate();
    const definition = template.deviceCompliancePolicyScriptDefinition;
    expect(template["@odata.type"]).toBe("#microsoft.graph.macOSCompliancePolicy");
    expect(template.roleScopeTagIds).toEqual(["0"]);
    expect(template.deviceCompliancePolicyScript).toMatchObject({ displayName: SCRIPT_NAME });
    expect(definition).toMatchObject({ displayName: SCRIPT_NAME, platform: "macOS", runAsAccount: "system" });

    const script = Buffer.from(definition.detectionScriptContentBase64, "base64").toString("utf8");
    expect(script.startsWith("#!/bin/bash\n")).toBe(true);
    expect(definition.rules.Rules.map((rule) => rule.SettingName)).toEqual(SETTING_NAMES);
    for (const rule of definition.rules.Rules) {
      expect(rule).toMatchObject({ Operator: "IsEquals", DataType: "String", Operand: "True" });
      expect(script).toContain(`"${rule.SettingName}":"%s"`);
    }
  });

  it("loads with the import prefix and the macOS platform", async () => {
    const policies = await fetchCompliancePolicies();
    const template = policies.find((policy) => policy.displayName === `${IMPORT_PREFIX}${POLICY_NAME}`);

    expect(template).toMatchObject({ "@odata.type": "#microsoft.graph.macOSCompliancePolicy" });
  });

  it("previews the policy without a tenant write", async () => {
    const tasks = (await buildTaskQueueAsync(["compliance"], "create")).filter(
      (task) => task.itemName === `${IMPORT_PREFIX}${POLICY_NAME}`
    );
    const client = createClient();

    const results = await executeTasks(tasks, createContext(client, true));

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ success: true });
    expect(client.post).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("creates the macOS script, then the policy that references it", async () => {
    const client = createClient();
    const template = readTemplate();

    await createCompliancePolicy(client as never, template);

    expect(client.post).toHaveBeenCalledTimes(2);
    const [scriptEndpoint, scriptBody] = client.post.mock.calls[0];
    expect(scriptEndpoint).toBe(SCRIPTS);
    expect(scriptBody).toMatchObject({
      displayName: SCRIPT_NAME,
      platform: "macOS",
      runAsAccount: "system",
      detectionScriptContent: template.deviceCompliancePolicyScriptDefinition.detectionScriptContentBase64,
    });

    const [policyEndpoint, policyBody] = client.post.mock.calls[1] as unknown as [string, Record<string, unknown>];
    expect(policyEndpoint).toBe(POLICIES);
    expect(policyBody).not.toHaveProperty("deviceCompliancePolicyScriptDefinition");
    const scriptReference = policyBody.deviceCompliancePolicyScript as { deviceComplianceScriptId: string; rulesContent: string };
    expect(scriptReference.deviceComplianceScriptId).toBe("script-1");
    expect(JSON.parse(Buffer.from(scriptReference.rulesContent, "base64").toString("utf8"))).toEqual(
      template.deviceCompliancePolicyScriptDefinition.rules
    );
  });

  it("queues the macOS script for delete after its policy in a strict prefix run", async () => {
    resets.push(configureImportPrefix({ prefix: "[smokeweb] ", strict: true }));
    clearCategoryCache("compliance");

    const tasks = await buildTaskQueueAsync(["compliance"], "delete", {
      categorySelections: { compliance: { selectedItems: [`[smokeweb] ${POLICY_NAME}`] } },
    });
    const names = tasks.map((task) => task.itemName);

    expect(names).toContain(`[smokeweb] ${SCRIPT_NAME}`);
    expect(names.indexOf(`[smokeweb] ${SCRIPT_NAME}`)).toBeGreaterThan(names.indexOf(`[smokeweb] ${POLICY_NAME}`));
  });

  describe("strict prefix run against a fake tenant", () => {
    const SMOKE = "[smokeweb] ";

    async function run(operationMode: OperationMode): Promise<HydrationTask[]> {
      const tasks = await buildTaskQueueAsync(["compliance"], operationMode, {
        categorySelections: { compliance: { selectedItems: [`${SMOKE}${POLICY_NAME}`] } },
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let done: { error: unknown } | undefined;
        executeTasks(tasks, {
          client: createGraphClient({ getToken: async () => "app-only-token" }),
          operationMode,
          isPreview: false,
          stopOnFirstError: false,
        }).then(
          () => (done = { error: undefined }),
          (error: unknown) => (done = { error })
        );
        while (!done) await vi.advanceTimersByTimeAsync(1000);
        if (done.error) throw done.error;
      } finally {
        vi.useRealTimers();
      }
      return tasks;
    }

    it("creates the macOS script and policy, then deletes the policy before its script and leaves a look-alike", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
      const fake = createFakeGraphTenant();
      const [lookAlike] = fake.seed(SCRIPTS, [{ displayName: `${SMOKE}${SCRIPT_NAME}`, description: "Made by hand" }]);
      vi.stubGlobal("fetch", fake.fetch);
      resets.push(installPublicFileFetch());
      clearCategoryCache("compliance");

      const created = await run("create");

      for (const task of created) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const posts = fake.requests.filter((request) => request.method === "POST");
      expect(posts.map((request) => request.path)).toEqual([SCRIPTS, POLICIES]);
      expect(posts[0].body).toMatchObject({ displayName: `${SMOKE}${SCRIPT_NAME}`, platform: "macOS" });
      expect((posts[0].body as { description: string }).description).toContain(HYDRATION_MARKER);
      const script = fake.objects[SCRIPTS].find((object) => object.id !== lookAlike.id);
      expect(posts[1].body).toMatchObject({
        displayName: `${SMOKE}${POLICY_NAME}`,
        deviceCompliancePolicyScript: { deviceComplianceScriptId: script?.id },
      });
      const policyId = fake.objects[POLICIES].find((object) => object.displayName === `${SMOKE}${POLICY_NAME}`)?.id;
      const requestCount = fake.requests.length;

      const deleted = await run("delete");

      for (const task of deleted) expect(task, `${task.itemName}: ${task.error}`).toMatchObject({ status: "success" });
      const deletes = fake.requests.slice(requestCount).filter((request) => request.method === "DELETE");
      expect(deletes.map((request) => request.path.split("/").pop())).toEqual([policyId, script?.id]);
      expect(fake.objects[SCRIPTS].map((object) => object.id)).toEqual([lookAlike.id]);
      expect(fake.unhandled).toEqual([]);
    });
  });
});
