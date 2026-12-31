/**
 * Windows Update Task Executor
 * Handles create and delete operations for Windows update policies. Mirrors
 * Import-IntuneWindowsUpdatePolicy in the PowerShell module: each template is routed by
 * @odata.type (feature update profiles to /deviceManagement/windowsFeatureUpdateProfiles,
 * quality update policies, standard and hotpatch, to /deviceManagement/windowsQualityUpdatePolicies),
 * policies are created unassigned, only an existing kit policy (marker in the description) with
 * the template name counts as a duplicate, and a tenant without a Windows Autopatch license is
 * not listed at all.
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { LICENSE_SKIP_REASONS, findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type WindowsUpdateTemplate } from "@/lib/templates/loader";
import { WINDOWS_FEATURE_UPDATE_PROFILE_TYPE, WINDOWS_QUALITY_UPDATE_POLICY_TYPE } from "@/lib/templates/windowsUpdateTypes";
import { IMPORT_PREFIX, hasHydrationMarker, isStrictPrefix, namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

export const WINDOWS_FEATURE_UPDATE_PROFILES_ENDPOINT = "/deviceManagement/windowsFeatureUpdateProfiles";

export const WINDOWS_QUALITY_UPDATE_POLICIES_ENDPOINT = "/deviceManagement/windowsQualityUpdatePolicies";

/** Template fields that are not part of any create body. */
const COMMON_NON_BODY_FIELDS = [
  "_windowsUpdateFilePath",
  "id",
  "createdDateTime",
  "lastModifiedDateTime",
  "version",
  "@odata.context",
  "assignments",
];

interface WindowsUpdateRoute {
  endpoint: string;
  cacheKey: "cachedFeatureUpdateProfiles" | "cachedQualityUpdatePolicies";
  /** The module's read-only properties of the type, beyond the common ones. */
  readOnlyFields: readonly string[];
}

/** The module's $typeRouting: the endpoint, tenant cache, and read-only fields of each @odata.type. */
const WINDOWS_UPDATE_ROUTES: Record<string, WindowsUpdateRoute> = {
  [WINDOWS_FEATURE_UPDATE_PROFILE_TYPE]: {
    endpoint: WINDOWS_FEATURE_UPDATE_PROFILES_ENDPOINT,
    cacheKey: "cachedFeatureUpdateProfiles",
    readOnlyFields: ["deployableContentDisplayName", "endOfSupportDate"],
  },
  [WINDOWS_QUALITY_UPDATE_POLICY_TYPE]: {
    endpoint: WINDOWS_QUALITY_UPDATE_POLICIES_ENDPOINT,
    cacheKey: "cachedQualityUpdatePolicies",
    readOnlyFields: [],
  },
};

function getWindowsUpdateRoute(odataType: string): WindowsUpdateRoute | undefined {
  return Object.hasOwn(WINDOWS_UPDATE_ROUTES, odataType) ? WINDOWS_UPDATE_ROUTES[odataType] : undefined;
}

/**
 * Find the Windows update template of a task, by file path or by name.
 */
export function findWindowsUpdateTemplate(task: HydrationTask): WindowsUpdateTemplate | undefined {
  const templates = getCachedTemplates("windowsUpdates") as WindowsUpdateTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._windowsUpdateFilePath === task.templatePath) ||
      namesMatch(template.displayName, task.itemName)
  );
}

/**
 * The create body of a Windows update template: the template without the file field and the
 * read-only fields of its type, unassigned, with the Default scope tag.
 */
export function buildWindowsUpdateBody(template: WindowsUpdateTemplate): Record<string, unknown> {
  const body: Record<string, unknown> = { ...template };
  const typeFields = getWindowsUpdateRoute(template["@odata.type"])?.readOnlyFields ?? [];
  for (const field of [...COMMON_NON_BODY_FIELDS, ...typeFields]) delete body[field];
  body.roleScopeTagIds = ["0"];
  return body;
}

function withoutImportPrefix(name: string): string {
  return name.startsWith(IMPORT_PREFIX) ? name.slice(IMPORT_PREFIX.length) : name;
}

/**
 * Execute a Windows update policy task (create or delete)
 */
export async function executeWindowsUpdateTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  if (context.operationMode === "delete") {
    // Graph rejects the list on a tenant without the Autopatch entitlement, and such a tenant
    // cannot hold kit Windows update policies, so delete is a clean no-op (as in the module).
    if (context.hasWindowsAutopatchLicense === false) {
      return { task, success: false, skipped: true, skipKind: "noOp", error: "Missing Windows Autopatch license" };
    }
    // Delete uses the shared resolver: marker and template name must both match.
    return executeDeleteTask(task, context);
  }

  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  // The engine skips the create before dispatch (getLicenseSkipReason); this keeps the executor safe on its own.
  if (context.hasWindowsAutopatchLicense === false) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: LICENSE_SKIP_REASONS.windowsAutopatch };
  }

  const template = findWindowsUpdateTemplate(task);
  if (!template) {
    console.error(`[Windows Update Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const displayName = template.displayName;
  const route = getWindowsUpdateRoute(template["@odata.type"]);
  if (!route) {
    return {
      task,
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: `Unsupported @odata.type: ${template["@odata.type"]}`,
    };
  }

  try {
    // Same lookup as the module: only a kit policy (marker in the description) matches,
    // by the prefixed name and, outside strict prefix mode, by the legacy unprefixed name.
    const policies = requireTenantCache(context, route.cacheKey);
    const tagged = policies.filter((policy) => hasHydrationMarker(policy.description));
    const getName = (policy: { displayName?: string }) => policy.displayName;
    const legacyName = withoutImportPrefix(displayName);
    const existing =
      findExistingByName(tagged, displayName, getName) ??
      (!isStrictPrefix() && legacyName !== displayName ? findExistingByName(tagged, legacyName, getName) : undefined);
    if (existing) {
      console.log(`[Windows Update Task] Policy already exists, skipping: "${displayName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    if (context.isPreview) {
      return { task, success: true, skipped: false };
    }

    const created = await context.client.post<{ id: string }>(route.endpoint, buildWindowsUpdateBody(template));
    policies.push({ id: created.id, displayName, description: template.description });
    return { task, success: true, skipped: false, createdId: created.id };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Windows Update Task] Failed to create Windows update policy: "${displayName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
