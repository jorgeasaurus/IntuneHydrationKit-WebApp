/**
 * An in-memory Microsoft Graph tenant for tests that run GraphClient and the engine for real.
 * It answers the collections that the hydration engine reads and writes, records every
 * request (each $batch sub-request as its own entry), and fails every request that it
 * does not know: the request is recorded in `unhandled` and the fetch rejects.
 */

const GRAPH_ORIGIN = "https://graph.microsoft.com";

const COLLECTIONS = [
  "/groups",
  "/deviceManagement/assignmentFilters",
  "/deviceManagement/deviceCompliancePolicies",
  "/deviceManagement/compliancePolicies",
  "/deviceManagement/deviceComplianceScripts",
  "/deviceManagement/configurationPolicies",
  "/deviceManagement/deviceConfigurations",
  "/deviceManagement/groupPolicyConfigurations",
  "/deviceManagement/intents",
  "/deviceManagement/windowsDriverUpdateProfiles",
  "/deviceManagement/windowsAutopilotDeploymentProfiles",
  "/deviceManagement/deviceEnrollmentConfigurations",
  "/deviceManagement/notificationMessageTemplates",
  "/deviceAppManagement/iosManagedAppProtections",
  "/deviceAppManagement/androidManagedAppProtections",
  "/identity/conditionalAccess/policies",
] as const;

/** Child collections that a create may write under an object that the same run created. */
const CHILD_COLLECTIONS = new Set(["localizedNotificationMessages"]);
const EMPTY_LISTS = new Set(["assignments", "settings"]);

export type TenantObject = { id: string } & Record<string, unknown>;

export interface RecordedRequest {
  method: string;
  /** Path without the version and the query, for example "/groups/seed-1". */
  path: string;
  /** Path with the query, as sent. */
  url: string;
  version: string;
  body?: unknown;
  viaBatch: boolean;
}

interface FakeResponse {
  status: number;
  body?: unknown;
}

export interface FakeGraphTenant {
  /** Objects per collection path, for example `objects["/groups"]`. */
  objects: Record<string, TenantObject[]>;
  requests: RecordedRequest[];
  unhandled: string[];
  /** Fetch for Graph URLs. Other URLs are unhandled. */
  fetch: typeof fetch;
  /** Add objects with ids "seed-<n>". Returns the added objects. */
  seed(collection: string, objects: Array<Record<string, unknown>>): TenantObject[];
  seededIds(): Set<string>;
}

function notFound(): FakeResponse {
  return { status: 404, body: { error: { code: "ResourceNotFound", message: "Resource not found" } } };
}

/** The "startswith(displayName,'X') or ..." filter that the groups prefetch sends. */
function applyStartsWithFilter(items: TenantObject[], filter: string | null): TenantObject[] {
  if (!filter) return items;
  const prefixes = [...filter.matchAll(/startswith\(displayName,'([^']*)'\)/g)].map((match) => match[1].toLowerCase());
  if (prefixes.length === 0) throw new Error(`fakeGraphTenant: unsupported $filter ${filter}`);
  return items.filter((item) => {
    const name = String(item.displayName ?? "").toLowerCase();
    return prefixes.some((prefix) => name.startsWith(prefix));
  });
}

export function createFakeGraphTenant(): FakeGraphTenant {
  const objects: Record<string, TenantObject[]> = Object.fromEntries(COLLECTIONS.map((path) => [path, []]));
  const requests: RecordedRequest[] = [];
  const unhandled: string[] = [];
  const seeded = new Set<string>();
  let nextSeed = 1;
  let nextNew = 1;

  function isScriptInUse(scriptId: string): boolean {
    return objects["/deviceManagement/deviceCompliancePolicies"].some(
      (policy) =>
        (policy.deviceCompliancePolicyScript as { deviceComplianceScriptId?: string } | undefined)
          ?.deviceComplianceScriptId === scriptId
    );
  }

  function handle(method: string, url: string, version: string, body: unknown, viaBatch: boolean): FakeResponse {
    const parsed = new URL(url, GRAPH_ORIGIN);
    const path = decodeURIComponent(parsed.pathname);
    requests.push({ method, path, url, version, body, viaBatch });

    const collection = COLLECTIONS.find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
    if (!collection) throw new Error(`no collection for ${path}`);
    const items = objects[collection];
    const [id, child, ...rest] = path.slice(collection.length).split("/").filter(Boolean);
    if (rest.length > 0) throw new Error(`unsupported path ${path}`);
    const item = id ? items.find((candidate) => candidate.id === id) : undefined;

    if (method === "GET" && !id) {
      const listed = applyStartsWithFilter(items, parsed.searchParams.get("$filter"));
      // The notification reference check expands the noncompliance actions of each policy.
      const expandsActions = parsed.searchParams.get("$expand")?.startsWith("scheduledActionsForRule");
      return {
        status: 200,
        body: { value: listed.map((entry) => (expandsActions ? { scheduledActionsForRule: [], ...entry } : entry)) },
      };
    }
    if (method === "GET" && id && !child) return item ? { status: 200, body: item } : notFound();
    if (method === "GET" && child && EMPTY_LISTS.has(child)) return item ? { status: 200, body: { value: [] } } : notFound();
    if (method === "POST" && !id) {
      const created = { ...(body as Record<string, unknown>), id: `new-${nextNew++}` };
      items.push(created);
      return { status: 201, body: created };
    }
    if (method === "POST" && child && CHILD_COLLECTIONS.has(child)) {
      return item ? { status: 201, body: { id: `new-${nextNew++}` } } : notFound();
    }
    if (method === "PATCH" && id && !child) return item ? { status: 204 } : notFound();
    if (method === "DELETE" && id && !child) {
      if (!item) return notFound();
      if (collection === "/deviceManagement/deviceComplianceScripts" && isScriptInUse(id)) {
        return { status: 400, body: { error: { code: "BadRequest", message: "The script is assigned to a compliance policy." } } };
      }
      items.splice(items.indexOf(item), 1);
      return { status: 204 };
    }
    throw new Error(`unsupported ${method} ${path}`);
  }

  function respond({ status, body }: FakeResponse): Response {
    return status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    try {
      const match = /^https:\/\/graph\.microsoft\.com\/(v1\.0|beta)(\/.*)$/.exec(url);
      if (!match) throw new Error("not a Graph URL");
      const [, version, relativeUrl] = match;
      if (method === "POST" && relativeUrl === "/$batch") {
        const { requests: batch } = body as { requests: Array<{ id: string; method: string; url: string; body?: unknown }> };
        const responses = batch.map((request) => ({
          id: request.id,
          ...handle(request.method, request.url, version, request.body, true),
        }));
        return respond({ status: 200, body: { responses } });
      }
      return respond(handle(method, relativeUrl, version, body, false));
    } catch (error) {
      const message = `${method} ${url}: ${error instanceof Error ? error.message : String(error)}`;
      unhandled.push(message);
      throw new Error(`fakeGraphTenant: unhandled request ${message}`);
    }
  }) as typeof fetch;

  return {
    objects,
    requests,
    unhandled,
    fetch: fakeFetch,
    seed(collection, entries) {
      const added = entries.map((entry) => ({ ...entry, id: `seed-${nextSeed++}` }));
      for (const object of added) seeded.add(object.id);
      objects[collection].push(...added);
      return added;
    },
    seededIds: () => new Set(seeded),
  };
}
