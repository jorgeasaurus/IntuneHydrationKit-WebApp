/**
 * Windows Update Task Executor
 * Handles create and delete operations for Windows update policies (Windows feature update
 * profiles, /deviceManagement/windowsFeatureUpdateProfiles). Mirrors
 * Import-IntuneWindowsUpdatePolicy in the PowerShell module: policies are created unassigned,
 * only an existing kit policy (marker in the description) with the template name counts as a
 * duplicate, and a tenant without a Windows Autopatch license is not listed at all.
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { LICENSE_SKIP_REASONS, findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type WindowsUpdateTemplate } from "@/lib/templates/loader";
import { IMPORT_PREFIX, hasHydrationMarker, isStrictPrefix, namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

export const WINDOWS_FEATURE_UPDATE_PROFILES_ENDPOINT = "/deviceManagement/windowsFeatureUpdateProfiles";

export const WINDOWS_FEATURE_UPDATE_PROFILE_TYPE = "#microsoft.graph.windowsFeatureUpdateProfile";

/** Template fields that are not part of the create body (the module's read-only properties). */
const NON_BODY_FIELDS = [
  "_windowsUpdateFilePath",
  "id",
  "createdDateTime",
  "lastModifiedDateTime",
  "version",
  "@odata.context",
  "assignments",
  "deployableContentDisplayName",
  "endOfSupportDate",
] as const;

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
 * The create body of a Windows feature update template: the template without the file field
 * and read-only fields, unassigned, with the Default scope tag.
 */
export function buildWindowsUpdateBody(template: WindowsUpdateTemplate): Record<string, unknown> {
  const body: Record<string, unknown> = { ...template };
  for (const field of NON_BODY_FIELDS) delete body[field];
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
    // cannot hold kit feature update profiles, so delete is a clean no-op (as in the module).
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
  if (template["@odata.type"] !== WINDOWS_FEATURE_UPDATE_PROFILE_TYPE) {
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
    const profiles = requireTenantCache(context, "cachedFeatureUpdateProfiles");
    const tagged = profiles.filter((profile) => hasHydrationMarker(profile.description));
    const getName = (profile: { displayName?: string }) => profile.displayName;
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

    const created = await context.client.post<{ id: string }>(
      WINDOWS_FEATURE_UPDATE_PROFILES_ENDPOINT,
      buildWindowsUpdateBody(template)
    );
    profiles.push({ id: created.id, displayName, description: template.description });
    return { task, success: true, skipped: false, createdId: created.id };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Windows Update Task] Failed to create Windows update policy: "${displayName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
