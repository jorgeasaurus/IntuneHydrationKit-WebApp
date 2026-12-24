import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../setup/msw-handlers";

vi.mock("@/lib/auth/authUtils", () => ({
  assertActiveAccountMatches: vi.fn(),
  getAccessToken: vi.fn().mockResolvedValue("mock-access-token"),
}));

import { GraphClient } from "@/lib/graph/client";
import { executeTasksInBatches } from "@/lib/hydration/batchExecutor";
import { detectConflicts } from "@/lib/hydration/conflicts";
import { executeAppProtectionTask } from "@/lib/hydration/taskExecutors/appProtectionTask";
import { executeBaselineTask } from "@/lib/hydration/taskExecutors/baselineTask";
import { executeCISBaselineTask } from "@/lib/hydration/taskExecutors/cisBaselineTask";
import { executeComplianceTask } from "@/lib/hydration/taskExecutors/complianceTask";
import { executeEnrollmentTask } from "@/lib/hydration/taskExecutors/enrollmentTask";
import { executeFilterTask } from "@/lib/hydration/taskExecutors/filterTask";
import type { ExecutionContext } from "@/lib/hydration/types";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchAppProtectionPolicies,
  fetchBaselinePolicyByManifestFile,
  fetchCISBaselineManifest,
  fetchCISBaselinePolicyByManifestFile,
  fetchCompliancePolicies,
  fetchEnrollmentProfiles,
  fetchFilters,
  fetchOIBManifest,
} from "@/lib/templates/loader";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";
import type { HydrationTask, TaskCategory } from "@/types/hydration";
import { serveTemplateFiles } from "../../helpers/templateFiles";

const GRAPH_BASE = "https://graph.microsoft.com";
const SHARED_SUFFIX = ` - ${HYDRATION_MARKER}`;

type Json = Record<string, unknown>;
interface RecordedRequest {
  method: string;
  path: string;
  body?: Json;
}

function makeTask(
  category: TaskCategory,
  itemName: string,
  operation: "create" | "delete" = "create",
  templatePath?: string
): HydrationTask {
  return {
    id: `${category}-${operation}-${itemName}`,
    category,
    operation,
    itemName,
    templatePath,
    status: "pending",
  };
}

function makeContext(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    client: new GraphClient(),
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    ...overrides,
  };
}

async function recordRequest(request: Request, recorded: RecordedRequest[]): Promise<Json | undefined> {
  const url = new URL(request.url);
  const body =
    request.method === "GET" || request.method === "DELETE"
      ? undefined
      : ((await request.json().catch(() => undefined)) as Json | undefined);
  recorded.push({ method: request.method, path: decodeURIComponent(url.pathname), body });
  return body;
}

async function runWithFakeTimers<T>(fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let settled: { value?: T; error?: unknown } | undefined;
    fn().then(
      (value) => (settled = { value }),
      (error: unknown) => (settled = { error })
    );
    while (!settled) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    if ("error" in settled && settled.error !== undefined) throw settled.error;
    return settled.value as T;
  } finally {
    vi.useRealTimers();
  }
}

describe("hydration marker separator per object type (real loaders and Graph paths)", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearCategoryCache("filters");
    clearCategoryCache("compliance");
    clearCategoryCache("appProtection");
    clearCategoryCache("baseline");
    clearCategoryCache("cisBaseline");
    clearCategoryCache("enrollment");
    vi.restoreAllMocks();
  });

  describe("device filters", () => {
    const FILTER_NAME = "[IHD] Android - Samsung Devices";
    const BASE_DESC = "Filter for Samsung Android devices";

    it("sends bundled filter descriptions with the shared hyphen separator on sequential and batch creates", async () => {
      const restoreFetch = serveTemplateFiles();
      const filters = await fetchFilters().finally(restoreFetch);
      const bundled = filters.find((item) => item.displayName === FILTER_NAME);
      expect(bundled).toBeDefined();

      cacheTemplates("filters", filters);
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceManagement/assignmentFilters`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "filter-seq-1" }, { status: 201 });
        }),
        http.post(`${GRAPH_BASE}/beta/$batch`, async ({ request }) => {
          const body = (await recordRequest(request, recorded)) as { requests: Array<{ id: string }> };
          return HttpResponse.json({
            responses: body.requests.map(({ id }) => ({ id, status: 201, body: { id: "filter-batch-1" } })),
          });
        })
      );

      const seqResult = await executeFilterTask(
        makeTask("filters", FILTER_NAME),
        makeContext({ cachedFilters: [] })
      );
      expect(seqResult).toMatchObject({ success: true, skipped: false, createdId: "filter-seq-1" });

      const batchResults = await executeTasksInBatches(
        [makeTask("filters", FILTER_NAME)],
        makeContext({ cachedFilters: [] })
      );
      expect(batchResults[0]).toMatchObject({ success: true, skipped: false, createdId: "filter-batch-1" });

      const directPost = recorded.find((entry) => entry.path === "/beta/deviceManagement/assignmentFilters");
      expect(directPost?.body?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);

      const batchPost = recorded.find((entry) => entry.path === "/beta/$batch");
      const batchRequests = (batchPost?.body as { requests: Array<{ body: Json }> }).requests;
      expect(batchRequests[0].body.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
      expect(bundled?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
    });

    it("recognizes an existing filter with the old space-separated marker for delete, update, and conflict checks", async () => {
      const restoreFetch = serveTemplateFiles();
      const filters = await fetchFilters().finally(restoreFetch);
      cacheTemplates("filters", filters);

      const oldMarkerDescription = `${BASE_DESC} ${HYDRATION_MARKER}`;
      const existingFilter = {
        id: "filter-old-1",
        "@odata.type": "#microsoft.graph.deviceAndAppManagementAssignmentFilter" as const,
        displayName: FILTER_NAME,
        description: oldMarkerDescription,
        platform: "androidForWork" as const,
        rule: '(device.manufacturer -eq "outdated")',
      };

      const recorded: RecordedRequest[] = [];
      server.use(
        http.get(`${GRAPH_BASE}/beta/deviceManagement/assignmentFilters/filter-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json(existingFilter);
        }),
        http.patch(`${GRAPH_BASE}/beta/deviceManagement/assignmentFilters/filter-old-1`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...existingFilter, ...body });
        }),
        http.delete(`${GRAPH_BASE}/beta/deviceManagement/assignmentFilters/filter-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return new HttpResponse(null, { status: 204 });
        })
      );

      const conflicts = await detectConflicts(
        [makeTask("filters", FILTER_NAME)],
        makeContext({ cachedFilters: [existingFilter] })
      );
      expect(conflicts.conflicts).toEqual([
        expect.objectContaining({ existingId: "filter-old-1", marker: "present" }),
      ]);

      const updateResult = await executeFilterTask(
        makeTask("filters", FILTER_NAME),
        makeContext({ updateExisting: true, cachedFilters: [existingFilter] })
      );
      expect(updateResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "PATCH",
          path: "/beta/deviceManagement/assignmentFilters/filter-old-1",
        })
      );

      const deleteResult = await executeFilterTask(
        makeTask("filters", FILTER_NAME, "delete"),
        makeContext({ operationMode: "delete", cachedFilters: [existingFilter] })
      );
      expect(deleteResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/beta/deviceManagement/assignmentFilters/filter-old-1",
        })
      );
    });
  });

  describe("compliance policies", () => {
    const POLICY_NAME = "[IHD] Android-Compliance-FullyManaged";
    const BASE_DESC = "Android Compliance Policy for Fully Managed Devices";

    it("sends bundled compliance policy descriptions with the shared hyphen separator", async () => {
      const restoreFetch = serveTemplateFiles();
      const policies = await fetchCompliancePolicies().finally(restoreFetch);
      const bundled = policies.find((item) => item.displayName === POLICY_NAME);
      expect(bundled).toBeDefined();

      cacheTemplates("compliance", policies);
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceManagement/deviceCompliancePolicies`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "compliance-1" }, { status: 201 });
        })
      );

      const result = await executeComplianceTask(
        makeTask("compliance", POLICY_NAME),
        makeContext({ cachedCompliancePolicies: [] })
      );

      expect(result).toMatchObject({ success: true, skipped: false, createdId: "compliance-1" });
      expect(recorded[0]?.body?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
      expect(bundled?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
    });

    it("recognizes an existing compliance policy with the old space-separated marker for conflict and delete", async () => {
      const restoreFetch = serveTemplateFiles();
      const policies = await fetchCompliancePolicies().finally(restoreFetch);
      cacheTemplates("compliance", policies);

      const existingPolicy = {
        id: "compliance-old-1",
        displayName: POLICY_NAME,
        description: `${BASE_DESC} ${HYDRATION_MARKER}`,
      };
      const recorded: RecordedRequest[] = [];
      server.use(
        http.get(`${GRAPH_BASE}/beta/deviceManagement/deviceCompliancePolicies/compliance-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json(existingPolicy);
        }),
        http.get(
          `${GRAPH_BASE}/beta/deviceManagement/deviceCompliancePolicies/compliance-old-1/assignments`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return HttpResponse.json({ value: [] });
          }
        ),
        http.delete(
          `${GRAPH_BASE}/beta/deviceManagement/deviceCompliancePolicies/compliance-old-1`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return new HttpResponse(null, { status: 204 });
          }
        )
      );

      const conflicts = await detectConflicts(
        [makeTask("compliance", POLICY_NAME)],
        makeContext({ cachedCompliancePolicies: [existingPolicy] })
      );
      expect(conflicts.conflicts).toEqual([
        expect.objectContaining({ existingId: "compliance-old-1", marker: "present" }),
      ]);

      const deleteResult = await executeComplianceTask(
        makeTask("compliance", POLICY_NAME, "delete"),
        makeContext({ operationMode: "delete", cachedCompliancePolicies: [existingPolicy] })
      );
      expect(deleteResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/beta/deviceManagement/deviceCompliancePolicies/compliance-old-1",
        })
      );
    });
  });

  describe("app protection policies", () => {
    const POLICY_NAME = "[IHD] Android App Protection Policy";
    const BASE_DESC = "Microsoft Apps Only";

    it("sends bundled app protection policy descriptions with the shared hyphen separator", async () => {
      const restoreFetch = serveTemplateFiles();
      const policies = await fetchAppProtectionPolicies().finally(restoreFetch);
      const bundled = policies.find((item) => item.displayName === POLICY_NAME);
      expect(bundled).toBeDefined();

      cacheTemplates("appProtection", policies);
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "mam-1" }, { status: 201 });
        })
      );

      const result = await executeAppProtectionTask(
        makeTask("appProtection", POLICY_NAME),
        makeContext({ cachedAppProtectionPolicies: [] })
      );

      expect(result).toMatchObject({ success: true, skipped: false, createdId: "mam-1" });
      expect(recorded[0]?.body?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
      expect(bundled?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
    });

    it("recognizes an existing app protection policy with the old space-separated marker for conflict, recovery, and delete", async () => {
      const restoreFetch = serveTemplateFiles();
      const policies = await fetchAppProtectionPolicies().finally(restoreFetch);
      cacheTemplates("appProtection", policies);

      const existingPolicy = {
        id: "mam-old-1",
        "@odata.type": "#microsoft.graph.androidManagedAppProtection",
        _platform: "android" as const,
        displayName: POLICY_NAME,
        description: `${BASE_DESC} ${HYDRATION_MARKER}`,
      };
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json({ error: { code: "InternalServerError", message: "Lost response" } }, { status: 500 });
        }),
        http.get(`${GRAPH_BASE}/beta/deviceAppManagement/iosManagedAppProtections`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json({ value: [] });
        }),
        http.get(`${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json({ value: [existingPolicy] });
        }),
        http.get(`${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections/mam-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json(existingPolicy);
        }),
        http.get(
          `${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections/mam-old-1/assignments`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return HttpResponse.json({ value: [] });
          }
        ),
        http.delete(
          `${GRAPH_BASE}/beta/deviceAppManagement/androidManagedAppProtections/mam-old-1`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return new HttpResponse(null, { status: 204 });
          }
        )
      );

      const conflicts = await detectConflicts(
        [makeTask("appProtection", POLICY_NAME)],
        makeContext({ cachedAppProtectionPolicies: [existingPolicy] })
      );
      expect(conflicts.conflicts).toEqual([
        expect.objectContaining({ existingId: "mam-old-1", marker: "present" }),
      ]);

      const recovered = await runWithFakeTimers(() =>
        executeAppProtectionTask(
          makeTask("appProtection", POLICY_NAME),
          makeContext({ cachedAppProtectionPolicies: [] })
        )
      );
      expect(recovered).toMatchObject({ success: true, skipped: false, createdId: "mam-old-1" });

      const deleteResult = await executeAppProtectionTask(
        makeTask("appProtection", POLICY_NAME, "delete"),
        makeContext({ operationMode: "delete", cachedAppProtectionPolicies: [existingPolicy] })
      );
      expect(deleteResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/beta/deviceAppManagement/androidManagedAppProtections/mam-old-1",
        })
      );
    });
  });

  describe("OpenIntuneBaseline policies", () => {
    const OIB_PATH =
      "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (Audit Mode) - v3.1.json";
    const POLICY_NAME = "[IHD] Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (Audit Mode) - v3.1";
    const BASE_DESC = "OIBID:92CE33B8-FF64-4604-A18D-35555F26C4BE";

    async function loadBundledOIBPolicy() {
      const restoreFetch = serveTemplateFiles();
      return (async () => {
        const manifest = await fetchOIBManifest();
        const manifestFile = manifest?.files.find((entry) => entry.path === OIB_PATH);
        expect(manifestFile).toBeDefined();
        const policy = await fetchBaselinePolicyByManifestFile(manifestFile!);
        expect(policy).not.toBeNull();
        return policy!;
      })().finally(restoreFetch);
    }

    it("sends bundled OIB policy descriptions with the shared hyphen separator on sequential and batch creates", async () => {
      const policy = await loadBundledOIBPolicy();

      cacheTemplates("baseline", [policy]);
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "oib-seq-1" }, { status: 201 });
        }),
        http.post(`${GRAPH_BASE}/beta/$batch`, async ({ request }) => {
          const body = (await recordRequest(request, recorded)) as { requests: Array<{ id: string }> };
          return HttpResponse.json({
            responses: body.requests.map(({ id }) => ({ id, status: 201, body: { id: "oib-batch-1" } })),
          });
        })
      );

      const seqResult = await executeBaselineTask(
        makeTask("baseline", POLICY_NAME, "create", OIB_PATH),
        makeContext({ cachedSettingsCatalogPolicies: [] })
      );
      expect(seqResult).toMatchObject({ success: true, skipped: false, createdId: "oib-seq-1" });

      const batchResults = await executeTasksInBatches(
        [makeTask("baseline", POLICY_NAME, "create", OIB_PATH)],
        makeContext({ cachedSettingsCatalogPolicies: [] })
      );
      expect(batchResults[0]).toMatchObject({ success: true, skipped: false, createdId: "oib-batch-1" });

      const directPost = recorded.find((entry) => entry.path === "/beta/deviceManagement/configurationPolicies");
      expect(directPost?.body?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);

      const batchPost = recorded.find((entry) => entry.path === "/beta/$batch");
      const batchRequests = (batchPost?.body as { requests: Array<{ body: Json }> }).requests;
      expect(batchRequests[0].body.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
      expect(policy.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
    });

    it("recognizes an existing OIB policy with the old space-separated marker for conflict and delete", async () => {
      const policy = await loadBundledOIBPolicy();
      cacheTemplates("baseline", [policy]);

      const existingPolicy = {
        id: "oib-old-1",
        name: POLICY_NAME,
        description: `${BASE_DESC} ${HYDRATION_MARKER}`,
      };
      const recorded: RecordedRequest[] = [];
      server.use(
        http.get(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/oib-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json(existingPolicy);
        }),
        http.get(
          `${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/oib-old-1/settings`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return HttpResponse.json({ value: [] });
          }
        ),
        http.get(
          `${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/oib-old-1/assignments`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return HttpResponse.json({ value: [] });
          }
        ),
        http.delete(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/oib-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return new HttpResponse(null, { status: 204 });
        })
      );

      const conflicts = await detectConflicts(
        [makeTask("baseline", POLICY_NAME, "create", OIB_PATH)],
        makeContext({ cachedSettingsCatalogPolicies: [existingPolicy] })
      );
      expect(conflicts.conflicts).toEqual([
        expect.objectContaining({ existingId: "oib-old-1", marker: "present" }),
      ]);

      const deleteResult = await executeBaselineTask(
        makeTask("baseline", POLICY_NAME, "delete", OIB_PATH),
        makeContext({ operationMode: "delete", cachedSettingsCatalogPolicies: [existingPolicy] })
      );
      expect(deleteResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/beta/deviceManagement/configurationPolicies/oib-old-1",
        })
      );
    });
  });

  describe("CIS baseline policies", () => {
    const CIS_PATH =
      "4.0 - CIS Benchmarks/Intune Win11/CISv4 - WIN - L1 -  Service Enabled.json";
    const POLICY_NAME = "[IHD] CISv4 - WIN - L1 -  Service Enabled";
    const BASE_DESC =
      "This policy setting determines whether Enhanced Phishing Protection is in audit mode. This allows notifications to be sent to users regarding unsafe password events. Additionally, Enhanced Phishing Protection captures unsafe password entry events and sends diagnostic data through Microsoft Defender.\n\nThe recommended state for this setting is: Enabled.\n";

    async function loadBundledCISPolicy() {
      const restoreFetch = serveTemplateFiles();
      return (async () => {
        const manifest = await fetchCISBaselineManifest();
        const manifestFile = manifest?.files.find((entry) => entry.path === CIS_PATH);
        expect(manifestFile).toBeDefined();
        const policy = await fetchCISBaselinePolicyByManifestFile(manifestFile!);
        expect(policy).not.toBeNull();
        return policy!;
      })().finally(restoreFetch);
    }

    it("sends bundled CIS policy descriptions with the shared hyphen separator on sequential and batch creates", async () => {
      const policy = await loadBundledCISPolicy();

      cacheTemplates("cisBaseline", [policy]);
      const recorded: RecordedRequest[] = [];
      server.use(
        http.post(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "cis-seq-1" }, { status: 201 });
        }),
        http.post(`${GRAPH_BASE}/beta/$batch`, async ({ request }) => {
          const body = (await recordRequest(request, recorded)) as { requests: Array<{ id: string }> };
          return HttpResponse.json({
            responses: body.requests.map(({ id }) => ({ id, status: 201, body: { id: "cis-batch-1" } })),
          });
        })
      );

      const seqResult = await executeCISBaselineTask(
        makeTask("cisBaseline", POLICY_NAME, "create", CIS_PATH),
        makeContext({ cachedSettingsCatalogPolicies: [] })
      );
      expect(seqResult).toMatchObject({ success: true, skipped: false, createdId: "cis-seq-1" });

      const batchResults = await executeTasksInBatches(
        [makeTask("cisBaseline", POLICY_NAME, "create", CIS_PATH)],
        makeContext({ cachedSettingsCatalogPolicies: [] })
      );
      expect(batchResults[0]).toMatchObject({ success: true, skipped: false, createdId: "cis-batch-1" });

      const directPost = recorded.find((entry) => entry.path === "/beta/deviceManagement/configurationPolicies");
      expect(directPost?.body?.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);

      const batchPost = recorded.find((entry) => entry.path === "/beta/$batch");
      const batchRequests = (batchPost?.body as { requests: Array<{ body: Json }> }).requests;
      expect(batchRequests[0].body.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
      expect(policy.description).toBe(`${BASE_DESC}${SHARED_SUFFIX}`);
    });

    it("recognizes an existing CIS policy with the old space-separated marker for delete", async () => {
      const policy = await loadBundledCISPolicy();
      cacheTemplates("cisBaseline", [policy]);

      const existingPolicy = {
        id: "cis-old-1",
        name: POLICY_NAME,
        description: `${BASE_DESC} ${HYDRATION_MARKER}`,
      };
      const recorded: RecordedRequest[] = [];
      server.use(
        http.get(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/cis-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json(existingPolicy);
        }),
        http.get(
          `${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/cis-old-1/assignments`,
          async ({ request }) => {
            await recordRequest(request, recorded);
            return HttpResponse.json({ value: [] });
          }
        ),
        http.delete(`${GRAPH_BASE}/beta/deviceManagement/configurationPolicies/cis-old-1`, async ({ request }) => {
          await recordRequest(request, recorded);
          return new HttpResponse(null, { status: 204 });
        })
      );

      const deleteResult = await executeCISBaselineTask(
        makeTask("cisBaseline", POLICY_NAME, "delete", CIS_PATH),
        makeContext({ operationMode: "delete", cachedSettingsCatalogPolicies: [existingPolicy] })
      );
      expect(deleteResult).toMatchObject({ success: true, skipped: false });
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/beta/deviceManagement/configurationPolicies/cis-old-1",
        })
      );
    });
  });

  describe("Autopilot enrollment profiles (hyphen-free exception)", () => {
    it("keeps a plain space separator for bundled Autopilot deployment profiles so Graph accepts them", async () => {
      const profileName = "[IHD] Default Autopilot Deployment Profile";
      const restoreFetch = serveTemplateFiles();
      const profiles = await fetchEnrollmentProfiles().finally(restoreFetch);
      cacheTemplates("enrollment", profiles);

      const recorded: RecordedRequest[] = [];
      server.use(
        http.get(`${GRAPH_BASE}/beta/deviceManagement/windowsAutopilotDeploymentProfiles`, async ({ request }) => {
          await recordRequest(request, recorded);
          return HttpResponse.json({ value: [] });
        }),
        http.post(`${GRAPH_BASE}/beta/deviceManagement/windowsAutopilotDeploymentProfiles`, async ({ request }) => {
          const body = await recordRequest(request, recorded);
          return HttpResponse.json({ ...body, id: "autopilot-1" }, { status: 201 });
        })
      );

      const result = await executeEnrollmentTask(makeTask("enrollment", profileName), makeContext());

      expect(result).toMatchObject({ success: true, skipped: false, createdId: "autopilot-1" });
      const post = recorded.find((entry) => entry.method === "POST");
      expect(post?.body?.description).toBe(
        `User Driven Azure AD Join with Standard User ${HYDRATION_MARKER}`
      );
      expect(String(post?.body?.description)).not.toContain("-");
    });
  });
});
