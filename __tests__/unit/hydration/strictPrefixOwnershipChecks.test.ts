// @vitest-environment node
/**
 * Two ways in which a strict prefix run could take an object that is not its own: the lookup
 * after a compliance script create with a lost response, and tenant lists that the caller
 * supplies in the execution context. GraphClient runs for real; Graph is a stubbed fetch that
 * records every request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OUTCOME_UNKNOWN_NOT_FOUND, createGraphClient } from "@/lib/graph/client";
import { createCompliancePolicy } from "@/lib/graph/compliance";
import { executeTasks } from "@/lib/hydration/engine";
import type { ExecutionContext } from "@/lib/hydration/types";
import { HYDRATION_MARKER, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import type { CompliancePolicy, DeviceFilter } from "@/types/graph";
import type { HydrationTask } from "@/types/hydration";

const SMOKE = "[smoke-web] ";
const SCRIPTS = "/deviceManagement/deviceComplianceScripts";
const POLICIES = "/deviceManagement/deviceCompliancePolicies";
const MARKED = `Seeded - ${HYDRATION_MARKER}`;

interface StubRequest {
  method: string;
  path: string;
  body?: unknown;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Graph that lists `scripts`. The script POST adds `created` when one is given and answers 500,
 * like a create whose response was lost. The policy POST succeeds. Any other request fails.
 */
function stubGraph(scripts: Array<Record<string, unknown>>, created?: Record<string, unknown>): StubRequest[] {
  const requests: StubRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(url).pathname.replace(/^\/(beta|v1\.0)/, "");
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ method, path, body });
      if (method === "GET" && path === SCRIPTS) return json(200, { value: scripts });
      if (method === "POST" && path === SCRIPTS) {
        if (created) scripts.push(created);
        return json(500, { error: { code: "InternalServerError", message: "Failed" } });
      }
      if (method === "POST" && path === POLICIES) return json(201, { ...body, id: "policy-1" });
      throw new Error(`unhandled ${method} ${url}`);
    })
  );
  return requests;
}

/** A Custom Compliance template, with the names that the loader gives it for the prefix. */
function customCompliance(prefix: string): CompliancePolicy {
  return {
    "@odata.type": "#microsoft.graph.windows10CompliancePolicy",
    displayName: `${prefix}Windows Custom Compliance`,
    description: HYDRATION_MARKER,
    deviceCompliancePolicyScript: {},
    deviceCompliancePolicyScriptDefinition: {
      displayName: "Windows Custom Compliance Script",
      detectionScriptContentBase64: "V3JpdGUtT3V0cHV0IDE=",
      rules: { Rules: [] },
    },
  } as unknown as CompliancePolicy;
}

async function createWithFakeTimers(policy: CompliancePolicy): Promise<{ value?: CompliancePolicy; error?: Error }> {
  const result = createCompliancePolicy(createGraphClient({ getToken: async () => "app-only-token" }), policy).then(
    (value) => ({ value }),
    (error: Error) => ({ error })
  );
  await vi.runAllTimersAsync();
  return result;
}

const policyPosts = (requests: StubRequest[]) => requests.filter((request) => request.method === "POST" && request.path === POLICIES);
const scriptIdOf = (request: StubRequest) =>
  (request.body as { deviceCompliancePolicyScript?: { deviceComplianceScriptId?: string } }).deviceCompliancePolicyScript
    ?.deviceComplianceScriptId;

describe("strict prefix: ownership checks", () => {
  let resets: Array<() => void>;

  beforeEach(() => {
    resets = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const reset of resets.toReversed()) reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("compliance script create with a lost response", () => {
    const scriptName = `${SMOKE}Windows Custom Compliance Script`;

    it("control: the default prefix takes the script with the name, marker or not", async () => {
      const requests = stubGraph([], { id: "created-script", displayName: "Windows Custom Compliance Script", description: "" });

      const { value } = await createWithFakeTimers(customCompliance(""));

      expect(value).toMatchObject({ id: "policy-1" });
      expect(policyPosts(requests).map(scriptIdOf)).toEqual(["created-script"]);
    });

    it("does not take a script with the smoke name and no marker for the one it created", async () => {
      const unmarked = { id: "pre-existing", displayName: scriptName, description: "Made by hand" };
      resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
      const requests = stubGraph([unmarked]);

      const { error } = await createWithFakeTimers(customCompliance(SMOKE));

      expect(error?.message).toContain(OUTCOME_UNKNOWN_NOT_FOUND);
      expect(policyPosts(requests)).toEqual([]);
    });

    it("takes the marked script that it created, also when an unmarked one with the name is listed first", async () => {
      const unmarked = { id: "pre-existing", displayName: scriptName, description: "Made by hand" };
      const created = { id: "created-script", displayName: scriptName, description: HYDRATION_MARKER };
      resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
      const requests = stubGraph([unmarked], created);

      const { value } = await createWithFakeTimers(customCompliance(SMOKE));

      expect(value).toMatchObject({ id: "policy-1" });
      expect(policyPosts(requests).map(scriptIdOf)).toEqual(["created-script"]);
    });
  });

  describe("tenant lists supplied in the execution context", () => {
    const filterName = "Windows - Dell Devices";
    const filter = (displayName: string) =>
      ({ id: "pre-existing", displayName, description: MARKED, platform: "windows10AndLater", rule: "" }) as DeviceFilter;
    const deleteTask = (prefix: string): HydrationTask[] => [
      { id: "task-1", category: "filters", operation: "delete", itemName: `${prefix}${filterName}`, status: "pending" },
    ];
    const context = (cachedFilters: DeviceFilter[]): ExecutionContext => ({
      client: createGraphClient({ getToken: async () => "app-only-token" }),
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      cachedFilters,
    });

    it("control: the default prefix uses a supplied list and deletes the kit object in it", async () => {
      const kitFilter = filter(`[IHD] ${filterName}`);
      // The delete reads the filter again by ID, then its assignments.
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") return new Response(null, { status: 204 });
        return json(200, url.endsWith("/assignmentFilters/pre-existing") ? kitFilter : { value: [] });
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = executeTasks(deleteTask("[IHD] "), context([kitFilter]));
      await vi.runAllTimersAsync();
      await result;

      const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE");
      expect(deletes.map(([url]) => String(url))).toEqual([expect.stringMatching(/\/assignmentFilters\/pre-existing$/)]);
    });

    it("fails before any request when a supplied list holds a name without the run prefix", async () => {
      resets.push(configureImportPrefix({ prefix: SMOKE, strict: true }));
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);

      const result = executeTasks(deleteTask(SMOKE), context([filter(`[SMOKE-WEB] ${filterName}`)])).then(
        () => undefined,
        (error: Error) => error
      );
      await vi.runAllTimersAsync();

      expect((await result)?.message).toMatch(/cachedFilters.*"\[SMOKE-WEB\] Windows - Dell Devices"/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
