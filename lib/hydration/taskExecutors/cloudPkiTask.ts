/* oxlint-disable react-doctor/async-await-in-loop -- Cloud PKI CA polling waits sequentially between bounded GET retries. */
/**
 * Cloud PKI Task Executor
 * Handles create and delete operations for Microsoft Cloud PKI certification authorities,
 * trusted certificate profiles, and SCEP certificate profiles.
 *
 * Mirrors Import-IntuneCloudPki, Test-HydrationCloudPkiCertificationAuthorityReady,
 * Wait-HydrationCloudPkiCertificationAuthority, and Remove-HydrationCloudPkiCertificationAuthority
 * in the PowerShell module:
 * - Creates require the CLOUD_PKI service plan (fail closed when missing or unverifiable).
 * - Objects are created in dependency order: root CA -> issuing CA (certificationAuthorityIssuerId) ->
 *   trusted certificate profiles (public X.509 DER from CA certificateDownloadUrl) ->
 *   SCEP profiles (issuing CA scepServerUrl keeping {{CloudPKIFQDN}} and rootCertificate@odata.bind).
 * - Profiles are created unassigned with the Default scope tag ("0") and no stored secrets or private keys.
 * - Only CAs carrying the hydration marker and prefixed name are reused; paused or revoked kit CAs
 *   stop dependents immediately without polling.
 * - Deletes run in reverse order: SCEP -> trusted -> issuing CA -> root CA. The kit never pauses or
 *   revokes a CA; an active/paused issuing CA is skipped with manual steps, and a root CA is deleted
 *   only when no issuing CA remains anchored to it.
 */

import { HydrationTask } from "@/types/hydration";
import { getGraphEndpoint } from "@/lib/graph/endpoints";
import { checkLicenses } from "@/lib/graph/prerequisites";
import {
  CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT,
  CLOUD_PKI_CA_FOLDER,
  CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT,
  ROOT_CA_TYPE,
  isCloudPkiCaKind,
  type CloudPkiCertSource,
  type CloudPkiTemplate,
  type TenantCloudCertificationAuthority,
} from "@/lib/templates/cloudPkiTypes";
import { getCachedTemplates } from "@/lib/templates/loader";
import {
  IMPORT_PREFIX,
  addHydrationMarker,
  hasHydrationMarker,
  isStrictPrefix,
  namesMatch,
} from "@/lib/utils/hydrationMarker";
import { RunCancelledError, isRunCancelledError } from "@/lib/utils/retry";
import { cleanPolicyRecursively } from "../cleaners";
import { getCloudPkiCertificateContent } from "../cloudPkiCertificate";
import { DELETE_REASONS, executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { ExecutionContext, ExecutionResult } from "../types";
import {
  findCloudPkiTemplate,
  findExistingByName,
  getCloudPkiLicenseSkipReason,
  requireTenantCache,
  sleepWithExecutionControl,
} from "../utils";

/** Delays before each CA readiness poll (5s, 10s, 15s, 30s, 60s), matching Wait-HydrationCloudPkiCertificationAuthority. */
export const CLOUD_PKI_CA_POLL_DELAYS_MS: readonly number[] = [5_000, 10_000, 15_000, 30_000, 60_000];

export const CLOUD_PKI_MANUAL_REVOKE_STEPS =
  "Cloud PKI deletes an issuing CA only after it is paused, its leaf certificates are revoked, and the CA is revoked. " +
  "The kit does not revoke CAs; do it in the Intune admin center (Tenant administration > Cloud PKI), then run the delete again";

/** Internal template metadata and Graph read-only properties stripped before creating a Cloud PKI object. */
const CLOUD_PKI_NON_BODY_FIELDS = [
  "_cloudPkiFilePath",
  "_cloudPkiFolder",
  "_cloudPkiKind",
  "_cloudPkiCertSource",
  "certificationAuthorityStatus",
  "certificateDownloadUrl",
  "scepServerUrl",
  "certificateSigningRequest",
  "certificateRevocationListUrl",
  "certificationAuthorityIssuerUri",
  "ocspResponderUri",
  "thumbprint",
  "serialNumber",
  "subjectName",
  "validityStartDateTime",
  "validityEndDateTime",
  "eTag",
  "versionNumber",
  "rootCertificateCommonName",
];

type RequiredCaProperty = "certificateDownloadUrl" | "scepServerUrl";

type DependencyState<T> =
  | { state: "ready"; object: T }
  | { state: "pending"; object?: T }
  | { state: "unavailable"; reason: string };

interface CloudPkiRunState {
  caStates: Partial<Record<CloudPkiCertSource, DependencyState<TenantCloudCertificationAuthority>>>;
  rootTrustedStates: Map<string, DependencyState<{ id: string; displayName?: string }>>;
  certContentCache: Map<string, string>;
  scepDeleteIncomplete: boolean;
  profileDeleteIncomplete: boolean;
  deletedCaIds: Set<string>;
}

const runStates = new WeakMap<ExecutionContext, CloudPkiRunState>();

function getRunState(context: ExecutionContext): CloudPkiRunState {
  let state = runStates.get(context);
  if (!state) {
    state = {
      caStates: {},
      rootTrustedStates: new Map(),
      certContentCache: new Map(),
      scepDeleteIncomplete: false,
      profileDeleteIncomplete: false,
      deletedCaIds: new Set(),
    };
    runStates.set(context, state);
  }
  return state;
}

function withoutImportPrefix(name: string): string {
  return name.toLowerCase().startsWith(IMPORT_PREFIX.toLowerCase()) ? name.slice(IMPORT_PREFIX.length) : name;
}

function isNotFoundError(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  return status === 404 || /\[404\]|ResourceNotFound/i.test(message ?? "");
}

function isNoMarkerSkip(error: string | undefined): boolean {
  if (!error) return false;
  const normalized = error.replace(/^Would skip:\s*/i, "");
  return normalized === DELETE_REASONS.noMarker;
}

/**
 * Tests whether a Cloud PKI certification authority is active and exposes every required property.
 * Mirrors Test-HydrationCloudPkiCertificationAuthorityReady.ps1.
 */
export function isCloudPkiCaReady(
  ca: TenantCloudCertificationAuthority | undefined | null,
  requiredProperties: readonly RequiredCaProperty[]
): boolean {
  if (!ca || typeof ca.id !== "string" || !ca.id.trim()) return false;
  if (ca.certificationAuthorityStatus !== "active") return false;
  return requiredProperties.every((property) => {
    const value = ca[property];
    return typeof value === "string" && value.trim().length > 0;
  });
}

async function waitDelay(context: ExecutionContext, delayMs: number): Promise<void> {
  if (context.shouldCancel?.()) throw new RunCancelledError();
  const outcome =
    typeof context.client.wait === "function"
      ? await context.client.wait(delayMs)
      : await sleepWithExecutionControl(delayMs, context);
  if (outcome === "cancelled" || context.shouldCancel?.()) {
    throw new RunCancelledError();
  }
}

/**
 * Polls a Cloud PKI certification authority until it is active and exposes requiredProperties.
 * Returns immediately without a read when already ready; returns the last CA object read otherwise.
 * Mirrors Wait-HydrationCloudPkiCertificationAuthority.ps1.
 */
export async function waitForCloudPkiCaReady(
  context: ExecutionContext,
  ca: TenantCloudCertificationAuthority,
  requiredProperties: readonly RequiredCaProperty[],
  delaysMs: readonly number[] = CLOUD_PKI_CA_POLL_DELAYS_MS
): Promise<TenantCloudCertificationAuthority> {
  let current = ca;
  for (const delayMs of delaysMs) {
    if (isCloudPkiCaReady(current, requiredProperties)) {
      return current;
    }

    await waitDelay(context, delayMs);
    try {
      const refreshed = await context.client.get<TenantCloudCertificationAuthority>(
        `${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/${ca.id}`,
        "beta"
      );
      if (refreshed) {
        current = refreshed;
      }
    } catch (error) {
      if (isRunCancelledError(error)) throw error;
      console.warn(`[Cloud PKI Task] Could not refresh CA "${ca.id}":`, error);
    }
  }

  return current;
}

/**
 * Build a clean Graph create body from a Cloud PKI template: strips internal and read-only fields,
 * sets displayName, adds the hydration marker to description, and enforces Default scope tag ["0"].
 */
export function buildCloudPkiCreateBody(template: CloudPkiTemplate): Record<string, unknown> {
  const cleaned = cleanPolicyRecursively(template) as Record<string, unknown>;
  for (const field of CLOUD_PKI_NON_BODY_FIELDS) {
    delete cleaned[field];
  }
  cleaned.displayName = template.displayName;
  cleaned.description = addHydrationMarker(template.description);
  cleaned.roleScopeTagIds = ["0"];
  return cleaned;
}

/**
 * Match an existing kit CA for create-mode reuse.
 * Mirrors Import-IntuneCloudPki: a CA is never adopted on its name alone (must carry the
 * hydration marker, match cloudCertificationAuthorityType, and match the prefixed name).
 */
function findExistingCloudPkiCaForCreate(
  cas: readonly TenantCloudCertificationAuthority[],
  template: CloudPkiTemplate
): TenantCloudCertificationAuthority | undefined {
  return cas.find(
    (ca) =>
      (!ca.cloudCertificationAuthorityType ||
        ca.cloudCertificationAuthorityType === template.cloudCertificationAuthorityType) &&
      hasHydrationMarker(ca.description) &&
      namesMatch(ca.displayName, template.displayName)
  );
}

/**
 * Match an existing CA for delete mode (prefixed or legacy unprefixed outside strict mode),
 * preferring a tagged kit CA when both marked and unmarked objects share a name.
 */
function findCloudPkiCaForDelete(
  cas: readonly TenantCloudCertificationAuthority[],
  template: CloudPkiTemplate
): TenantCloudCertificationAuthority | undefined {
  const typed = cas.filter(
    (ca) =>
      !ca.cloudCertificationAuthorityType ||
      ca.cloudCertificationAuthorityType === template.cloudCertificationAuthorityType
  );
  const findByName = (candidates: TenantCloudCertificationAuthority[]) => {
    if (isStrictPrefix()) {
      return candidates.find((ca) => namesMatch(ca.displayName, template.displayName));
    }
    const exact = findExistingByName(candidates, template.displayName, (ca) => ca.displayName);
    if (exact) return exact;
    const stripped = withoutImportPrefix(template.displayName).toLowerCase();
    return candidates.find(
      (ca) => ca.displayName !== undefined && withoutImportPrefix(ca.displayName).toLowerCase() === stripped
    );
  };
  return findByName(typed.filter((ca) => hasHydrationMarker(ca.description))) ?? findByName(typed);
}

/**
 * Match an existing device configuration profile for create-mode reuse.
 * Mirrors Select-HydrationExistingMatch -Name -LegacyName -PreferTagged in the module.
 */
function findExistingCloudPkiProfile(
  profiles: ReadonlyArray<{ id: string; displayName?: string; description?: string; "@odata.type"?: string }>,
  template: CloudPkiTemplate
): { id: string; displayName?: string; description?: string; "@odata.type"?: string } | undefined {
  const typed = profiles.filter(
    (profile) => !profile["@odata.type"] || profile["@odata.type"] === template["@odata.type"]
  );
  const getName = (profile: { displayName?: string }) => profile.displayName;
  const legacyName = withoutImportPrefix(template.displayName);
  const matchIn = (candidates: typeof typed) =>
    findExistingByName(candidates, template.displayName, getName) ??
    (!isStrictPrefix() && legacyName !== template.displayName
      ? findExistingByName(candidates, legacyName, getName)
      : undefined);

  return matchIn(typed.filter((profile) => hasHydrationMarker(profile.description))) ?? matchIn(typed);
}

function getAllCachedCloudPkiTemplates(): CloudPkiTemplate[] {
  const cached = getCachedTemplates("cloudPki");
  return Array.isArray(cached) ? (cached as CloudPkiTemplate[]) : [];
}

function hasDuplicateCaTemplates(templates: readonly CloudPkiTemplate[]): boolean {
  const rootCount = templates.filter((template) => template._cloudPkiKind === "RootCA").length;
  const issuingCount = templates.filter((template) => template._cloudPkiKind === "IssuingCA").length;
  return rootCount > 1 || issuingCount > 1;
}

function hasDuplicateTrustedCertSourcesInFolder(templates: readonly CloudPkiTemplate[], folder: string): boolean {
  const seen = new Set<CloudPkiCertSource>();
  for (const template of templates) {
    if (template._cloudPkiFolder !== folder || template._cloudPkiKind !== "TrustedRoot") continue;
    if (!template._cloudPkiCertSource) continue;
    if (seen.has(template._cloudPkiCertSource)) return true;
    seen.add(template._cloudPkiCertSource);
  }
  return false;
}

function getInactiveCaHint(status: string): string {
  return status === "revoked"
    ? "Run the delete to remove it, then run the hydration again"
    : "Resume it in the Intune admin center (Tenant administration > Cloud PKI), then run the hydration again";
}

async function resolveExistingCaDependency(
  source: CloudPkiCertSource,
  context: ExecutionContext,
  state: CloudPkiRunState
): Promise<DependencyState<TenantCloudCertificationAuthority>> {
  const recorded = state.caStates[source];
  if (recorded) return recorded;

  const allTemplates = getAllCachedCloudPkiTemplates();
  const caTemplate = allTemplates.find((template) => template._cloudPkiKind === source);
  if (!caTemplate) {
    const missing: DependencyState<TenantCloudCertificationAuthority> = {
      state: "unavailable",
      reason: `no CA template in the ${CLOUD_PKI_CA_FOLDER} folder`,
    };
    state.caStates[source] = missing;
    return missing;
  }

  if (!context.cachedCloudCertificationAuthorities) {
    const unavailable: DependencyState<TenantCloudCertificationAuthority> = {
      state: "unavailable",
      reason: "existing Cloud PKI CAs could not be read",
    };
    state.caStates[source] = unavailable;
    return unavailable;
  }

  const existing = findExistingCloudPkiCaForCreate(context.cachedCloudCertificationAuthorities, caTemplate);
  if (!existing) {
    const absent: DependencyState<TenantCloudCertificationAuthority> = {
      state: "unavailable",
      reason: `'${caTemplate.displayName}' was not created`,
    };
    state.caStates[source] = absent;
    return absent;
  }

  const status = existing.certificationAuthorityStatus ?? "";
  if (status === "revoked" || status === "paused") {
    const stopped: DependencyState<TenantCloudCertificationAuthority> = {
      state: "unavailable",
      reason: `'${caTemplate.displayName}' is ${status}. ${getInactiveCaHint(status)}`,
    };
    state.caStates[source] = stopped;
    return stopped;
  }

  if (context.isPreview) {
    const pending: DependencyState<TenantCloudCertificationAuthority> = { state: "pending", object: existing };
    state.caStates[source] = pending;
    return pending;
  }

  const requiredProps: RequiredCaProperty[] =
    source === "RootCA" ? ["certificateDownloadUrl"] : ["scepServerUrl", "certificateDownloadUrl"];
  const ready = await waitForCloudPkiCaReady(context, existing, requiredProps);
  const resolved: DependencyState<TenantCloudCertificationAuthority> = isCloudPkiCaReady(ready, requiredProps)
    ? { state: "ready", object: ready }
    : {
        state: "unavailable",
        reason: `'${caTemplate.displayName}' is not ready yet (status '${ready.certificationAuthorityStatus ?? "unknown"}'). Run the hydration again`,
      };
  state.caStates[source] = resolved;
  return resolved;
}

function resolveRootTrustedDependency(
  folder: string,
  context: ExecutionContext,
  state: CloudPkiRunState
): DependencyState<{ id: string; displayName?: string }> {
  const recorded = state.rootTrustedStates.get(folder);
  if (recorded) return recorded;

  const allTemplates = getAllCachedCloudPkiTemplates();
  const rootTrustedTemplate = allTemplates.find(
    (template) =>
      template._cloudPkiFolder === folder &&
      template._cloudPkiKind === "TrustedRoot" &&
      template._cloudPkiCertSource === "RootCA"
  );
  if (!rootTrustedTemplate) {
    return { state: "unavailable", reason: `no trusted root certificate template in the ${folder} folder` };
  }

  if (!context.cachedDeviceConfigurations) {
    return { state: "unavailable", reason: "existing device configurations could not be read" };
  }

  const existing = findExistingCloudPkiProfile(context.cachedDeviceConfigurations, rootTrustedTemplate);
  if (existing) {
    const resolved: DependencyState<{ id: string; displayName?: string }> = { state: "ready", object: existing };
    state.rootTrustedStates.set(folder, resolved);
    return resolved;
  }

  return { state: "unavailable", reason: `'${rootTrustedTemplate.displayName}' was not created` };
}

async function getCachedCertificateContent(
  url: string,
  cache: Map<string, string>
): Promise<string> {
  const cached = cache.get(url);
  if (cached) return cached;
  const content = await getCloudPkiCertificateContent(url);
  cache.set(url, content);
  return content;
}

async function ensureCloudPkiLicenseVerified(context: ExecutionContext): Promise<void> {
  if (context.hasCloudPkiLicense !== undefined) return;
  try {
    const licenses = await checkLicenses(context.client);
    context.hasCloudPkiLicense = licenses.hasCloudPkiLicense;
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    context.hasCloudPkiLicense = false;
    context.cloudPkiLicenseError = error instanceof Error ? error.message : String(error);
  }
}

async function executeCreateCa(
  task: HydrationTask,
  template: CloudPkiTemplate,
  context: ExecutionContext,
  state: CloudPkiRunState
): Promise<ExecutionResult> {
  const kind = template._cloudPkiKind as CloudPkiCertSource;
  const requiredProps: RequiredCaProperty[] =
    kind === "RootCA" ? ["certificateDownloadUrl"] : ["scepServerUrl", "certificateDownloadUrl"];

  let existingCas: TenantCloudCertificationAuthority[];
  try {
    existingCas = requireTenantCache(context, "cachedCloudCertificationAuthorities");
  } catch (error) {
    state.caStates[kind] = { state: "unavailable", reason: "existing Cloud PKI CAs could not be read" };
    return {
      task,
      success: false,
      skipped: false,
      error: error instanceof Error ? error.message : String(error),
      ...(context.prefetchErrorStatuses?.cachedCloudCertificationAuthorities !== undefined
        ? { errorStatus: context.prefetchErrorStatuses.cachedCloudCertificationAuthorities }
        : {}),
    };
  }

  const existing = findExistingCloudPkiCaForCreate(existingCas, template);
  if (existing) {
    const status = existing.certificationAuthorityStatus ?? "";
    if (status === "revoked" || status === "paused") {
      state.caStates[kind] = {
        state: "unavailable",
        reason: `'${template.displayName}' is ${status}. ${getInactiveCaHint(status)}`,
      };
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }
    if (context.isPreview) {
      state.caStates[kind] = { state: "pending", object: existing };
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }
    const ready = await waitForCloudPkiCaReady(context, existing, requiredProps);
    state.caStates[kind] = isCloudPkiCaReady(ready, requiredProps)
      ? { state: "ready", object: ready }
      : {
          state: "unavailable",
          reason: `'${template.displayName}' is not ready yet (status '${ready.certificationAuthorityStatus ?? "unknown"}'). Run the hydration again`,
        };
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }

  let issuerId: string | undefined;
  if (kind === "IssuingCA") {
    const rootState = await resolveExistingCaDependency("RootCA", context, state);
    if (rootState.state === "unavailable" || (rootState.state === "pending" && !context.isPreview)) {
      const reason = rootState.state === "unavailable" ? rootState.reason : "the root CA was not created";
      state.caStates.IssuingCA = { state: "unavailable", reason: `'${template.displayName}' was not created` };
      return {
        task,
        success: false,
        skipped: true,
        skipKind: "blocked",
        error: `Dependency not available - ${reason}`,
      };
    }
    if (rootState.state === "ready") {
      issuerId = rootState.object.id;
    }
  }

  if (context.isPreview) {
    state.caStates[kind] = { state: "pending" };
    return { task, success: true, skipped: false };
  }

  const body = buildCloudPkiCreateBody(template);
  if (issuerId) {
    body.certificationAuthorityIssuerId = issuerId;
  }

  try {
    const created = await context.client.post<TenantCloudCertificationAuthority>(
      CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT,
      body,
      "beta"
    );
    const cacheEntry: TenantCloudCertificationAuthority = {
      ...created,
      displayName: created.displayName ?? template.displayName,
      description: created.description ?? String(body.description),
      cloudCertificationAuthorityType:
        created.cloudCertificationAuthorityType ?? template.cloudCertificationAuthorityType,
    };
    existingCas.push(cacheEntry);

    const ready = await waitForCloudPkiCaReady(context, cacheEntry, requiredProps);
    const index = existingCas.findIndex((item) => item.id === cacheEntry.id);
    if (index !== -1) existingCas[index] = ready;

    if (isCloudPkiCaReady(ready, requiredProps)) {
      state.caStates[kind] = { state: "ready", object: ready };
      return { task, success: true, skipped: false, createdId: created.id };
    }

    state.caStates[kind] = {
      state: "unavailable",
      reason: `'${template.displayName}' is not active yet. Run the hydration again`,
    };
    return {
      task,
      success: true,
      skipped: false,
      createdId: created.id,
      warning: `Created; not active yet (status '${ready.certificationAuthorityStatus ?? "unknown"}'). Run the hydration again to create the objects that depend on it`,
    };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    state.caStates[kind] = { state: "unavailable", reason: `'${template.displayName}' could not be created` };
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}

async function executeCreateTrustedProfile(
  task: HydrationTask,
  template: CloudPkiTemplate,
  context: ExecutionContext,
  state: CloudPkiRunState
): Promise<ExecutionResult> {
  const folder = template._cloudPkiFolder;
  const certSource = template._cloudPkiCertSource;
  const recordRootTrusted = (next: DependencyState<{ id: string; displayName?: string }>) => {
    if (certSource === "RootCA") state.rootTrustedStates.set(folder, next);
  };

  let existingProfiles: NonNullable<ExecutionContext["cachedDeviceConfigurations"]>;
  try {
    existingProfiles = requireTenantCache(context, "cachedDeviceConfigurations");
  } catch (error) {
    recordRootTrusted({ state: "unavailable", reason: "existing device configurations could not be read" });
    return {
      task,
      success: false,
      skipped: false,
      error: error instanceof Error ? error.message : String(error),
      ...(context.prefetchErrorStatuses?.cachedDeviceConfigurations !== undefined
        ? { errorStatus: context.prefetchErrorStatuses.cachedDeviceConfigurations }
        : {}),
    };
  }

  const existing = findExistingCloudPkiProfile(existingProfiles, template);
  if (existing) {
    recordRootTrusted({ state: "ready", object: existing });
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }

  if (!certSource) {
    return {
      task,
      success: false,
      skipped: false,
      error: `certFileName must name a CA template in the ${CLOUD_PKI_CA_FOLDER} folder, for example Cloud-PKI-Root-CA.cer`,
    };
  }

  const caState = await resolveExistingCaDependency(certSource, context, state);
  if (caState.state === "unavailable" || (caState.state === "pending" && !context.isPreview)) {
    const reason = caState.state === "unavailable" ? caState.reason : "a dependency was not created";
    recordRootTrusted({ state: "unavailable", reason: `'${template.displayName}' was not created` });
    return {
      task,
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: `Dependency not available - ${reason}`,
    };
  }

  if (context.isPreview) {
    recordRootTrusted({ state: "pending" });
    return { task, success: true, skipped: false };
  }

  try {
    const downloadUrl = caState.state === "ready" ? caState.object.certificateDownloadUrl : undefined;
    if (!downloadUrl) {
      throw new Error("The Cloud PKI CA did not return a certificateDownloadUrl");
    }
    const certBase64 = await getCachedCertificateContent(downloadUrl, state.certContentCache);
    const body = buildCloudPkiCreateBody(template);
    body.trustedRootCertificate = certBase64;

    const created = await context.client.post<{ id: string; displayName?: string }>(
      CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT,
      body,
      "beta"
    );
    existingProfiles.push({
      id: created.id,
      displayName: template.displayName,
      description: String(body.description),
      "@odata.type": template["@odata.type"],
    });
    recordRootTrusted({ state: "ready", object: { id: created.id, displayName: template.displayName } });
    return { task, success: true, skipped: false, createdId: created.id };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    recordRootTrusted({ state: "unavailable", reason: `'${template.displayName}' could not be created` });
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}

async function executeCreateScepProfile(
  task: HydrationTask,
  template: CloudPkiTemplate,
  context: ExecutionContext,
  state: CloudPkiRunState
): Promise<ExecutionResult> {
  const folder = template._cloudPkiFolder;

  let existingProfiles: NonNullable<ExecutionContext["cachedDeviceConfigurations"]>;
  try {
    existingProfiles = requireTenantCache(context, "cachedDeviceConfigurations");
  } catch (error) {
    return {
      task,
      success: false,
      skipped: false,
      error: error instanceof Error ? error.message : String(error),
      ...(context.prefetchErrorStatuses?.cachedDeviceConfigurations !== undefined
        ? { errorStatus: context.prefetchErrorStatuses.cachedDeviceConfigurations }
        : {}),
    };
  }

  const existing = findExistingCloudPkiProfile(existingProfiles, template);
  if (existing) {
    return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
  }

  const issuingState = await resolveExistingCaDependency("IssuingCA", context, state);
  const rootTrustedState = resolveRootTrustedDependency(folder, context, state);

  for (const dependency of [issuingState, rootTrustedState]) {
    if (dependency.state === "unavailable" || (dependency.state === "pending" && !context.isPreview)) {
      const reason = dependency.state === "unavailable" ? dependency.reason : "a dependency was not created";
      return {
        task,
        success: false,
        skipped: true,
        skipKind: "blocked",
        error: `Dependency not available - ${reason}`,
      };
    }
  }

  if (context.isPreview) {
    return { task, success: true, skipped: false };
  }

  try {
    const scepServerUrl = issuingState.state === "ready" ? issuingState.object.scepServerUrl : undefined;
    const rootTrustedId = rootTrustedState.state === "ready" ? rootTrustedState.object.id : undefined;
    if (!scepServerUrl || !rootTrustedId) {
      throw new Error("The issuing CA scepServerUrl or trusted root certificate profile ID is missing");
    }

    const body = buildCloudPkiCreateBody(template);
    const graphBase = getGraphEndpoint().replace(/\/$/, "");
    body.scepServerUrls = [scepServerUrl];
    body["rootCertificate@odata.bind"] = `${graphBase}/beta/deviceManagement/deviceConfigurations('${rootTrustedId}')`;

    const created = await context.client.post<{ id: string; displayName?: string }>(
      CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT,
      body,
      "beta"
    );
    existingProfiles.push({
      id: created.id,
      displayName: template.displayName,
      description: String(body.description),
      "@odata.type": template["@odata.type"],
    });
    return { task, success: true, skipped: false, createdId: created.id };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}

async function executeDeleteCa(
  task: HydrationTask,
  template: CloudPkiTemplate,
  context: ExecutionContext,
  state: CloudPkiRunState
): Promise<ExecutionResult> {
  const previewPrefix = context.isPreview ? "Would skip: " : "";

  if (state.profileDeleteIncomplete) {
    const reason = "Not deleted: not all certificate profiles were deleted. Run the delete again";
    return { task, success: false, skipped: true, skipKind: "blocked", error: `${previewPrefix}${reason}` };
  }

  const cachedCas = context.cachedCloudCertificationAuthorities;
  if (!cachedCas) {
    // Without the license the tenant has no Cloud PKI CAs to read; report Skipped rather than Failed.
    // A license check that could not read the service plans proves nothing, so keep the list failure.
    await ensureCloudPkiLicenseVerified(context);
    if (context.hasCloudPkiLicense === false && !context.cloudPkiLicenseError) {
      return {
        task,
        success: false,
        skipped: true,
        skipKind: "noOp",
        error: "Microsoft Cloud PKI license is missing, so there are no Cloud PKI CAs to delete",
      };
    }
    try {
      requireTenantCache(context, "cachedCloudCertificationAuthorities");
    } catch (error) {
      return {
        task,
        success: false,
        skipped: false,
        error: error instanceof Error ? error.message : String(error),
        ...(context.prefetchErrorStatuses?.cachedCloudCertificationAuthorities !== undefined
          ? { errorStatus: context.prefetchErrorStatuses.cachedCloudCertificationAuthorities }
          : {}),
      };
    }
    return { task, success: false, skipped: false, error: "Cloud PKI certification authorities cache is unavailable" };
  }

  const match = findCloudPkiCaForDelete(cachedCas, template);
  if (!match?.id) {
    return { task, success: false, skipped: true, skipKind: "noOp", error: DELETE_REASONS.notFound };
  }

  if (!hasHydrationMarker(match.description)) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: `${previewPrefix}${DELETE_REASONS.noMarker}` };
  }

  // Re-read the CA by ID before deleting to confirm the hydration marker and current CA status.
  let current: TenantCloudCertificationAuthority;
  try {
    current = await context.client.get<TenantCloudCertificationAuthority>(
      `${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/${match.id}`,
      "beta"
    );
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    if (isNotFoundError(error)) {
      state.deletedCaIds.add(match.id.toLowerCase());
      const index = cachedCas.findIndex((item) => item.id === match.id);
      if (index !== -1) cachedCas.splice(index, 1);
      return { task, success: false, skipped: true, skipKind: "noOp", error: DELETE_REASONS.notFound };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      task,
      success: false,
      skipped: false,
      error: `Safety checks did not complete, so the object was not deleted: ${message}`,
      ...getGraphErrorInfo(error),
    };
  }

  if (!hasHydrationMarker(current.description)) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: `${previewPrefix}${DELETE_REASONS.noMarker}` };
  }

  const status = current.certificationAuthorityStatus ?? match.certificationAuthorityStatus ?? "unknown";
  if (template._cloudPkiKind === "IssuingCA" && status !== "revoked") {
    const reason = `Not deleted: CA status is '${status}'. ${CLOUD_PKI_MANUAL_REVOKE_STEPS}`;
    return { task, success: false, skipped: true, skipKind: "blocked", error: `${previewPrefix}${reason}` };
  }

  if (template._cloudPkiKind === "RootCA") {
    // The prefetched cache holds only run-visible names (strict prefix mode drops admin-owned or
    // differently prefixed CAs), so check anchoring against a fresh, unfiltered tenant list.
    let tenantCas: TenantCloudCertificationAuthority[];
    try {
      tenantCas = await context.client.getCollection<TenantCloudCertificationAuthority>(
        CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT,
        "beta"
      );
    } catch (error) {
      if (isRunCancelledError(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return {
        task,
        success: false,
        skipped: false,
        error: `Safety checks did not complete, so the object was not deleted: ${message}`,
        ...getGraphErrorInfo(error),
      };
    }
    const anchored = tenantCas.filter(
      (ca) =>
        ca.cloudCertificationAuthorityType !== ROOT_CA_TYPE &&
        ca.certificationAuthorityIssuerId?.toLowerCase() === match.id.toLowerCase() &&
        !state.deletedCaIds.has(ca.id.toLowerCase())
    );
    if (anchored.length > 0) {
      const reason =
        `Not deleted: ${anchored.length} issuing CA(s) are still anchored to this root CA. ` +
        `A root CA can be deleted only after its issuing CAs. ${CLOUD_PKI_MANUAL_REVOKE_STEPS}`;
      return { task, success: false, skipped: true, skipKind: "blocked", error: `${previewPrefix}${reason}` };
    }
  }

  if (context.isPreview) {
    state.deletedCaIds.add(match.id.toLowerCase());
    return { task, success: true, skipped: false };
  }

  try {
    await context.client.delete(`${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/${match.id}`, "beta");
    state.deletedCaIds.add(match.id.toLowerCase());
    const index = cachedCas.findIndex((item) => item.id === match.id);
    if (index !== -1) cachedCas.splice(index, 1);
    return { task, success: true, skipped: false };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      task,
      success: false,
      skipped: false,
      error: `Delete failed: ${errorMessage}`,
      ...getGraphErrorInfo(error),
    };
  }
}

async function executeDeleteCloudPkiTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  const state = getRunState(context);
  const template = findCloudPkiTemplate(task);

  if (!template) {
    return executeDeleteTask(task, context);
  }

  if (template._cloudPkiKind === "Scep") {
    const result = await executeDeleteTask(task, context);
    const failed = !result.success && !result.skipped;
    const blocked = result.skipped && result.skipKind === "blocked" && !isNoMarkerSkip(result.error);
    if (failed || blocked) {
      state.scepDeleteIncomplete = true;
      state.profileDeleteIncomplete = true;
    }
    return result;
  }

  if (template._cloudPkiKind === "TrustedRoot") {
    if (state.scepDeleteIncomplete) {
      state.profileDeleteIncomplete = true;
      const reason = "Not deleted: not all SCEP profiles that may reference them were deleted. Run the delete again";
      return {
        task,
        success: false,
        skipped: true,
        skipKind: "blocked",
        error: context.isPreview ? `Would skip: ${reason}` : reason,
      };
    }
    const result = await executeDeleteTask(task, context);
    const failed = !result.success && !result.skipped;
    const blocked = result.skipped && result.skipKind === "blocked" && !isNoMarkerSkip(result.error);
    if (failed || blocked) {
      state.profileDeleteIncomplete = true;
    }
    return result;
  }

  if (isCloudPkiCaKind(template._cloudPkiKind)) {
    return executeDeleteCa(task, template, context, state);
  }

  return executeDeleteTask(task, context);
}

/**
 * Execute a Cloud PKI task (create or delete).
 */
export async function executeCloudPkiTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  if (context.operationMode === "delete") {
    return executeDeleteCloudPkiTask(task, context);
  }

  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  await ensureCloudPkiLicenseVerified(context);
  const licenseSkipReason = getCloudPkiLicenseSkipReason(context);
  if (licenseSkipReason) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: licenseSkipReason };
  }

  const template = findCloudPkiTemplate(task);
  if (!template) {
    console.error(`[Cloud PKI Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const allTemplates = getAllCachedCloudPkiTemplates();
  if (hasDuplicateCaTemplates(allTemplates)) {
    return {
      task,
      success: false,
      skipped: false,
      error: `The ${CLOUD_PKI_CA_FOLDER} folder must hold one root CA and one issuing CA template`,
    };
  }

  if (
    !isCloudPkiCaKind(template._cloudPkiKind) &&
    hasDuplicateTrustedCertSourcesInFolder(allTemplates, template._cloudPkiFolder)
  ) {
    return {
      task,
      success: false,
      skipped: false,
      error: `The ${template._cloudPkiFolder} folder must hold at most one trusted certificate template per CA`,
    };
  }

  const state = getRunState(context);
  switch (template._cloudPkiKind) {
    case "RootCA":
    case "IssuingCA":
      return executeCreateCa(task, template, context, state);
    case "TrustedRoot":
      return executeCreateTrustedProfile(task, template, context, state);
    case "Scep":
      return executeCreateScepProfile(task, template, context, state);
  }
}
