/**
 * An in-memory Microsoft Graph tenant. The smoke runner uses it in offline mode, and tests use it
 * to run GraphClient and the engine for real. It answers the collections that the hydration
 * engine reads and writes, the organization, licence and service principal reads, and records every request (each
 * $batch sub-request as its own entry). It fails every request that it does not know: the request
 * is recorded in `unhandled` and the fetch rejects.
 * Win32 apps get the content version, file, renewUpload and commit sequence of Intune, and the Azure Blob
 * block uploads to the signed URLs that the fake hands out are accepted and kept. Like Intune, the fake
 * refuses a second content version of an app that has no committed version, refuses a second
 * renewUpload, and does not support a DELETE of a content version.
 * A Conditional Access policy that targets agents gets the 400 / 1267 answer of a tenant without
 * a Microsoft Agent 365 or Microsoft 365 E7 licence.
 * With `staleIsofIndex` on, a list with an isof() filter shows only the seeded objects, as the live
 * tenant did when the isof() list did not show the apps that the run created.
 */
import { readFile, writeFile } from "node:fs/promises";

import { GRAPH_COLLECTIONS } from "./collections";

const GRAPH_ORIGIN = "https://graph.microsoft.com";
const MOBILE_APPS = "/deviceAppManagement/mobileApps";
const CONDITIONAL_ACCESS = "/identity/conditionalAccess/policies";
const CONTENT_PATH = /^\/deviceAppManagement\/mobileApps\/([^/]+)\/microsoft\.graph\.win32LobApp\/contentVersions(?:\/([^/]+)(?:\/files(?:\/([^/]+)(?:\/(commit|renewUpload))?)?)?)?$/;
const DEVICE_PREPARATION_TARGET = /^\/deviceManagement\/configurationPolicies\('([^']+)'\)\/(retrieve|set)EnrollmentTimeDeviceMembershipTarget$/;
const DEP_ENROLLMENT_PROFILES = /^\/deviceManagement\/depOnboardingSettings\/([^/]+)\/enrollmentProfiles(?:\/([^/]+))?$/;
const DEP_ONBOARDING = "/deviceManagement/depOnboardingSettings";
const BLOB_HOST = "fakestorage.blob.core.windows.net";

/** Child collections that a create may write under an object that the same run created. */
const CHILD_COLLECTIONS = new Set(["localizedNotificationMessages"]);
const EMPTY_LISTS = new Set(["assignments", "settings"]);

/** Tenant ID of the fake organization. */
export const FAKE_TENANT_ID = "5a0b1e00-0000-4000-8000-00000000f4ce";

/** Object ID of the Intune Provisioning Client service principal in the fake tenant. */
export const FAKE_PROVISIONING_SERVICE_PRINCIPAL_ID = "5a0b1e00-0000-4000-8000-0000000005e9";

/**
 * Microsoft 365 E3: Intune, Entra ID P1 and Windows Enterprise E3 (driver updates), no P2.
 * The service plan names are the ones that types/prerequisites.ts checks.
 */
const DEFAULT_SUBSCRIBED_SKUS = [
  {
    skuId: "05e9a617-0261-4cee-bb44-138d3ef5d965",
    skuPartNumber: "SPE_E3",
    capabilityStatus: "Enabled",
    servicePlans: [
      { servicePlanName: "INTUNE_A", provisioningStatus: "Success" },
      { servicePlanName: "AAD_PREMIUM", provisioningStatus: "Success" },
      { servicePlanName: "WIN10_PRO_ENT_SUB", provisioningStatus: "Success" },
    ],
  },
];

const AGENT_LICENSE_ERROR = {
  error: {
    code: "BadRequest",
    message:
      "1267: Cannot create or update Conditional Access policies that target agents. This capability requires a Microsoft Agent 365 or Microsoft 365 E7 license.",
  },
};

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
  /** The Authorization header of the request. */
  authorization?: string;
}

/** A Win32 content file: what Intune reports for `.../contentVersions/<v>/files/<id>`. */
export interface FakeContentFile {
  id: string;
  appId: string;
  sizeEncrypted: number;
  uploadState: string;
  azureStorageUri: string;
  /** Azure Storage answers 403 AuthenticationFailed to every upload to this file's URL. */
  rejectUpload: boolean;
  renewals: number;
}

/**
 * The part of a fake tenant that outlives one process: each smoke CLI call is one phase, so the
 * create phase saves the tenant and the delete phases load it. Requests (with their
 * Authorization headers), content files and blobs are not kept.
 */
export interface FakeTenantState {
  schema: "smoke-fake-tenant.v1";
  organizations: Array<{ id: string; displayName: string }>;
  subscribedSkus: Array<Record<string, unknown>>;
  objects: Record<string, TenantObject[]>;
  seededIds: string[];
  nextSeed: number;
  nextNew: number;
  /** See FakeGraphTenant.rejectUploadsPerAppName. */
  rejectUploadsPerAppName?: number;
  staleIsofIndex?: boolean;
}

interface FakeResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface FakeGraphTenant {
  /** Objects per collection path, for example `objects["/groups"]`. */
  objects: Record<string, TenantObject[]>;
  /** What GET /organization returns. The tenant guard expects exactly one with the tenant ID. */
  organizations: FakeTenantState["organizations"];
  /** What GET /subscribedSkus returns. */
  subscribedSkus: FakeTenantState["subscribedSkus"];
  requests: RecordedRequest[];
  unhandled: string[];
  /** Win32 content files by id. */
  contentFiles: Map<string, FakeContentFile>;
  /** Committed Azure blobs by path, for example "/content/file-1". */
  blobs: Map<string, Uint8Array>;
  /**
   * For each app display name, Azure Storage rejects the uploads of the first K apps with 403 AuthenticationFailed,
   * and their renewUpload ends in azureStorageUriRenewalFailed. 0 or absent: no upload is rejected.
   */
  rejectUploadsPerAppName?: number;
  /** True: a list with an isof() filter does not show the objects that were added after the seed. */
  staleIsofIndex: boolean;
  /** Fetch for Graph URLs and the signed upload URLs. Other URLs are unhandled. */
  fetch: typeof fetch;
  /** Add objects with ids "seed-<n>". Returns the added objects. */
  seed(collection: string, objects: Array<Record<string, unknown>>): TenantObject[];
  seededIds(): Set<string>;
  /** The tenant as a JSON value that createFakeGraphTenant can load again. */
  exportState(): FakeTenantState;
}

/** The 200 answer of Intune for the device group of a device preparation policy, also when it rejects the group. */
function targetResult(targetId: unknown, targetValidationErrorCode: string, validationSucceeded: boolean): FakeResponse {
  const status = { targetId, targetValidationErrorCode, validationSucceeded };
  return { status: 200, body: { validationSucceeded, enrollmentTimeDeviceMembershipTargetValidationStatuses: [status] } };
}
const rejectedTarget = (targetId: unknown) => targetResult(targetId, "securityGroupNotFound", false);

/** The Intune 400 that refuses a second content version of an app without a committed version. */
const CONTENT_NOT_COMMITTED_MESSAGE = "The mobile app content cannot be updated before the first content version is committed.";
/** The Intune 400 that refuses a renewUpload after a failed renewal. */
const RENEWAL_REFUSED_MESSAGE =
  "SAS renewal can not be started until status for SAS request or prior a renewal has transitioned to 'Success'.";

/** A 400 in the shape that Intune sends: the message is a JSON text with the zero operation ID. */
function intuneBadRequest(message: string): FakeResponse {
  const intuneMessage = `${message} - Operation ID (for customer support): 00000000-0000-0000-0000-000000000000`;
  return { status: 400, body: { error: { code: "BadRequest", message: JSON.stringify({ _version: 3, Message: intuneMessage }) } } };
}

function notFound(): FakeResponse {
  return { status: 404, body: { error: { code: "ResourceNotFound", message: "Resource not found" } } };
}

/**
 * The "startswith(displayName,'X') or ..." filter of the groups prefetch, or an isof() filter.
 * With a stale isof() index, an isof() filter shows only the seeded objects.
 */
function applyStartsWithFilter(
  items: TenantObject[],
  filter: string | null,
  staleIsof: { stale: boolean; seeded: ReadonlySet<string> }
): TenantObject[] {
  if (!filter) return items;
  const isOf = /^isof\('microsoft\.graph\.(\w+)'\)$/.exec(filter);
  if (isOf) {
    const indexed = staleIsof.stale ? items.filter((item) => staleIsof.seeded.has(item.id)) : items;
    return indexed.filter((item) => item["@odata.type"] === `#microsoft.graph.${isOf[1]}`);
  }
  const exact = /^displayName eq '(.*)'$/.exec(filter);
  if (exact) {
    const wanted = exact[1].replaceAll("''", "'").toLowerCase();
    return items.filter((item) => String(item.displayName ?? "").toLowerCase() === wanted);
  }
  const prefixes = [...filter.matchAll(/startswith\(displayName,'([^']*)'\)/g)].map((match) => match[1].toLowerCase());
  if (prefixes.length === 0) throw new Error(`fakeGraphTenant: unsupported $filter ${filter}`);
  return items.filter((item) => {
    const name = String(item.displayName ?? "").toLowerCase();
    return prefixes.some((prefix) => name.startsWith(prefix));
  });
}

/** True for a Conditional Access policy that includes agent users or agent identities. */
function targetsAgents(policy: unknown): boolean {
  const conditions = (policy as { conditions?: { agents?: unknown; clientApplications?: unknown } } | null)?.conditions;
  const clientApplications = conditions?.clientApplications as { includeAgentIdServicePrincipals?: unknown[] } | null | undefined;
  return Boolean(conditions?.agents) || (clientApplications?.includeAgentIdServicePrincipals?.length ?? 0) > 0;
}

export function createFakeGraphTenant(state?: FakeTenantState): FakeGraphTenant {
  const objects: Record<string, TenantObject[]> = Object.fromEntries(
    GRAPH_COLLECTIONS.map((path) => [path, structuredClone(state?.objects[path] ?? [])])
  );
  const depEnrollmentProfiles = new Map<string, TenantObject[]>();
  for (const [path, items] of Object.entries(state?.objects ?? {})) {
    const nested = DEP_ENROLLMENT_PROFILES.exec(path);
    if (nested && !nested[2]) depEnrollmentProfiles.set(nested[1], structuredClone(items));
  }
  const organizations = structuredClone(state?.organizations ?? [{ id: FAKE_TENANT_ID, displayName: "Smoke Fake Tenant" }]);
  const subscribedSkus = structuredClone(state?.subscribedSkus ?? DEFAULT_SUBSCRIBED_SKUS);
  const requests: RecordedRequest[] = [];
  const unhandled: string[] = [];
  const seeded = new Set<string>(state?.seededIds);
  const contentFiles = new Map<string, FakeContentFile>();
  const blobs = new Map<string, Uint8Array>();
  const stagedBlocks = new Map<string, Uint8Array>();
  const contentVersionsByApp = new Map<string, number>();
  const uploadsByAppName = new Map<string, number>();
  const targetAttemptsByGroup = new Map<string, number>();
  let nextSeed = state?.nextSeed ?? 1;
  let nextNew = state?.nextNew ?? 1;

  function isScriptInUse(scriptId: string): boolean {
    return objects["/deviceManagement/deviceCompliancePolicies"].some(
      (policy) =>
        (policy.deviceCompliancePolicyScript as { deviceComplianceScriptId?: string } | undefined)
          ?.deviceComplianceScriptId === scriptId
    );
  }

  /**
   * The device group of a device preparation policy. As in a live tenant, Intune does not find a group that
   * the run created until the third request. Like Graph, the read is a GET and the write is a POST.
   */
  function handleDepEnrollmentProfiles(method: string, [, tokenId, profileId]: string[], body: unknown): FakeResponse {
    const tokens = objects[DEP_ONBOARDING] ?? [];
    if (!tokens.some((token) => token.id === tokenId)) return notFound();
    const items = depEnrollmentProfiles.get(tokenId) ?? [];
    if (!depEnrollmentProfiles.has(tokenId)) depEnrollmentProfiles.set(tokenId, items);
    const item = profileId ? items.find((candidate) => candidate.id === profileId) : undefined;

    if (method === "GET" && !profileId) return { status: 200, body: { value: items } };
    if (method === "GET" && profileId) return item ? { status: 200, body: item } : notFound();
    if (method === "POST" && !profileId) {
      const created = { ...(body as Record<string, unknown>), id: `new-${nextNew++}` };
      items.push(created);
      return { status: 201, body: created };
    }
    if (method === "DELETE" && profileId) {
      if (!item) return notFound();
      items.splice(items.indexOf(item), 1);
      return { status: 204 };
    }
    throw new Error(`unsupported ${method} /deviceManagement/depOnboardingSettings/${tokenId}/enrollmentProfiles${profileId ? `/${profileId}` : ""}`);
  }

  function handleDevicePreparationTarget(method: string, [, policyId, action]: string[], body: unknown): FakeResponse {
    if (method !== (action === "set" ? "POST" : "GET")) {
      return { status: 400, body: { error: { code: "BadRequest", message: "No method match route template" } } };
    }
    const policy = objects["/deviceManagement/configurationPolicies"].find((candidate) => candidate.id === policyId);
    if (!policy) return notFound();
    if (action === "set") {
      const { enrollmentTimeDeviceMembershipTargets: targets } = body as {
        enrollmentTimeDeviceMembershipTargets: Array<{ targetId: string }>;
      };
      const { targetId } = targets[0];
      const attempts = (targetAttemptsByGroup.get(targetId) ?? 0) + 1;
      targetAttemptsByGroup.set(targetId, attempts);
      if (!seeded.has(targetId) && attempts < 3) return rejectedTarget(targetId);
      policy.deviceGroupId = targetId;
    }
    const targetId = policy.deviceGroupId;
    if (!targetId) return { status: 200, body: { validationSucceeded: true, enrollmentTimeDeviceMembershipTargetValidationStatuses: [] } };
    if (!objects["/groups"].some((group) => group.id === targetId)) return rejectedTarget(targetId);
    return targetResult(targetId, "unknown", true);
  }

  /** contentVersions, files, a file read and commit, on an app that exists. */
  function handleContent(method: string, [, appId, versionId, fileId, action]: string[], body: unknown): FakeResponse {
    const app = objects[MOBILE_APPS].find((candidate) => candidate.id === appId);
    if (!app) return notFound();
    if (method === "DELETE") return { status: 501, body: { error: { code: "NotImplemented", message: "Not implemented" } } };
    if (method === "POST" && !versionId) {
      const versions = contentVersionsByApp.get(appId) ?? 0;
      if (versions > 0 && !app.committedContentVersion) return intuneBadRequest(CONTENT_NOT_COMMITTED_MESSAGE);
      contentVersionsByApp.set(appId, versions + 1);
      return { status: 201, body: { id: `new-${nextNew++}` } };
    }
    if (method === "POST" && versionId && !fileId) {
      const id = `new-${nextNew++}`;
      const { sizeEncrypted } = body as { sizeEncrypted: number };
      const appName = String(app.displayName);
      const uploads = uploadsByAppName.get(appName) ?? 0;
      uploadsByAppName.set(appName, uploads + 1);
      const file = {
        id,
        appId,
        sizeEncrypted,
        uploadState: "azureStorageUriRequestSuccess",
        azureStorageUri: `https://${BLOB_HOST}/content/${id}?sv=fake&sig=fake-signature`,
        rejectUpload: uploads < (tenant.rejectUploadsPerAppName ?? 0),
        renewals: 0,
      };
      contentFiles.set(id, file);
      return { status: 201, body: { id } };
    }
    const file = fileId ? contentFiles.get(fileId) : undefined;
    if (!file || file.appId !== appId) return notFound();
    if (method === "GET" && !action) return { status: 200, body: file };
    if (method === "POST" && action === "renewUpload") {
      file.renewals += 1;
      if (file.renewals > 1) return intuneBadRequest(RENEWAL_REFUSED_MESSAGE);
      file.uploadState = "azureStorageUriRenewalFailed";
      return { status: 204 };
    }
    if (method === "POST" && action === "commit") {
      const blob = blobs.get(new URL(file.azureStorageUri).pathname);
      file.uploadState = blob?.byteLength === file.sizeEncrypted ? "commitFileSuccess" : "commitFileFailed";
      return { status: 204 };
    }
    throw new Error(`unsupported ${method} content request`);
  }

  /** Put Block and Put Block List on a signed URL that a content file has. */
  function handleBlob(method: string, url: URL, body: unknown): FakeResponse {
    const file = [...contentFiles.values()].find((candidate) => candidate.azureStorageUri.split("?")[0] === `${url.origin}${url.pathname}`);
    if (method !== "PUT" || !file) throw new Error("not a signed upload URL");
    if (file.rejectUpload) return { status: 403, body: "", headers: { "x-ms-error-code": "AuthenticationFailed" } };
    const comp = url.searchParams.get("comp");
    if (comp === "block") {
      stagedBlocks.set(`${url.pathname}|${url.searchParams.get("blockid")}`, new Uint8Array(body as Uint8Array));
      return { status: 201 };
    }
    if (comp === "blocklist") {
      const blockIds = [...String(body).matchAll(/<Latest>([^<]+)<\/Latest>/g)].map((match) => match[1]);
      const parts = blockIds.map((blockId) => stagedBlocks.get(`${url.pathname}|${blockId}`));
      if (parts.some((part) => !part)) return { status: 400 };
      blobs.set(url.pathname, new Uint8Array(Buffer.concat(parts as Uint8Array[])));
      return { status: 201 };
    }
    throw new Error(`unsupported blob operation ${comp}`);
  }

  function handle(
    method: string,
    url: string,
    version: string,
    body: unknown,
    viaBatch: boolean,
    authorization?: string
  ): FakeResponse {
    const parsed = new URL(url, GRAPH_ORIGIN);
    const path = decodeURIComponent(parsed.pathname);
    requests.push({ method, path, url, version, body, viaBatch, authorization });

    if (method === "GET" && path === "/organization") return { status: 200, body: { value: organizations } };
    if (method === "GET" && path === "/subscribedSkus") return { status: 200, body: { value: subscribedSkus } };
    // The lookup of the owner of the Autopilot device preparation group. It is not a tenant object of the run.
    if (method === "GET" && path === "/servicePrincipals") {
      return { status: 200, body: { value: [{ id: FAKE_PROVISIONING_SERVICE_PRINCIPAL_ID }] } };
    }

    const content = CONTENT_PATH.exec(path);
    if (content) return handleContent(method, content, body);
    const target = DEVICE_PREPARATION_TARGET.exec(path);
    if (target) return handleDevicePreparationTarget(method, target, body);
    const depProfiles = DEP_ENROLLMENT_PROFILES.exec(path);
    if (depProfiles) return handleDepEnrollmentProfiles(method, depProfiles, body);

    const collection = GRAPH_COLLECTIONS.find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
    if (!collection) throw new Error(`no collection for ${path}`);
    const items = objects[collection];
    const [id, child, ...rest] = path.slice(collection.length).split("/").filter(Boolean);
    if (rest.length > 0) throw new Error(`unsupported path ${path}`);
    const item = id ? items.find((candidate) => candidate.id === id) : undefined;

    if (method === "GET" && !id) {
      const listed = applyStartsWithFilter(items, parsed.searchParams.get("$filter"), { stale: tenant.staleIsofIndex, seeded });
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
      if (collection === CONDITIONAL_ACCESS && targetsAgents(body)) return { status: 400, body: AGENT_LICENSE_ERROR };
      const created = { ...(body as Record<string, unknown>), id: `new-${nextNew++}` };
      items.push(created);
      return { status: 201, body: created };
    }
    if (method === "POST" && child && CHILD_COLLECTIONS.has(child)) {
      return item ? { status: 201, body: { id: `new-${nextNew++}` } } : notFound();
    }
    if (method === "PATCH" && id && !child) {
      if (!item) return notFound();
      if (collection === MOBILE_APPS) Object.assign(item, body);
      return { status: 204 };
    }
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

  function respond({ status, body, headers }: FakeResponse): Response {
    return status === 204
      ? new Response(null, { status, headers })
      : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  }

  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const authorization = new Headers(init?.headers).get("authorization") ?? undefined;
    const target = URL.canParse(url) ? new URL(url) : undefined;
    if (target?.host === BLOB_HOST) {
      requests.push({ method, path: target.pathname, url, version: "azure", viaBatch: false });
      try {
        return respond(handleBlob(method, target, init?.body));
      } catch (error) {
        unhandled.push(`${method} ${url}: ${error instanceof Error ? error.message : String(error)}`);
        throw new Error(`fakeGraphTenant: unhandled request ${method} ${url}`);
      }
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    try {
      const match = /^https:\/\/graph\.microsoft\.com\/(v1\.0|beta)(\/.*)$/.exec(url);
      if (!match) throw new Error("not a Graph URL");
      const [, version, relativeUrl] = match;
      if (method === "POST" && relativeUrl === "/$batch") {
        const { requests: batch } = body as { requests: Array<{ id: string; method: string; url: string; body?: unknown }> };
        const responses = batch.map((request) => ({
          id: request.id,
          ...handle(request.method, request.url, version, request.body, true, authorization),
        }));
        return respond({ status: 200, body: { responses } });
      }
      return respond(handle(method, relativeUrl, version, body, false, authorization));
    } catch (error) {
      const message = `${method} ${url}: ${error instanceof Error ? error.message : String(error)}`;
      unhandled.push(message);
      throw new Error(`fakeGraphTenant: unhandled request ${message}`);
    }
  }) as typeof fetch;

  const tenant: FakeGraphTenant = {
    rejectUploadsPerAppName: state?.rejectUploadsPerAppName,
    objects,
    organizations,
    subscribedSkus,
    requests,
    unhandled,
    contentFiles,
    blobs,
    staleIsofIndex: state?.staleIsofIndex ?? false,
    fetch: fakeFetch,
    seed(collection, entries) {
      const added = entries.map((entry) => ({ ...entry, id: `seed-${nextSeed++}` }));
      for (const object of added) seeded.add(object.id);
      objects[collection].push(...added);
      return added;
    },
    seededIds: () => new Set(seeded),
    exportState: () =>
      structuredClone({
        schema: "smoke-fake-tenant.v1",
        organizations,
        subscribedSkus,
        objects: {
          ...objects,
          ...Object.fromEntries(
            [...depEnrollmentProfiles.entries()].map(([tokenId, items]) => [
              `${DEP_ONBOARDING}/${tokenId}/enrollmentProfiles`,
              items,
            ])
          ),
        },
        seededIds: [...seeded],
        nextSeed,
        nextNew,
        rejectUploadsPerAppName: tenant.rejectUploadsPerAppName,
        staleIsofIndex: tenant.staleIsofIndex,
      }),
  };
  return tenant;
}

/** Load a fake tenant from a state file, or undefined when the file does not exist. */
export async function readFakeTenantState(statePath: string): Promise<FakeTenantState | undefined> {
  let text: string;
  try {
    text = await readFile(statePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const state = JSON.parse(text) as FakeTenantState;
  if (state.schema !== "smoke-fake-tenant.v1") throw new Error(`${statePath} is not a smoke-fake-tenant.v1 state file`);
  return state;
}

export async function writeFakeTenantState(statePath: string, tenant: FakeGraphTenant): Promise<void> {
  await writeFile(statePath, `${JSON.stringify(tenant.exportState(), null, 2)}\n`);
}
