/**
 * Windows Remediation Task Executor
 * Handles create and delete operations for Intune Remediations (device health scripts,
 * /deviceManagement/deviceHealthScripts). Mirrors Import-IntuneRemediation in the
 * PowerShell module: remediations are created unassigned, and only an existing kit
 * remediation (marker in the description) with the template name counts as a duplicate.
 */

import { HydrationTask } from "@/types/hydration";
import { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { findExistingByName, requireTenantCache } from "../utils";
import { getCachedTemplates, type RemediationTemplate } from "@/lib/templates/loader";
import { IMPORT_PREFIX, hasHydrationMarker, isStrictPrefix, namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

export const DEVICE_HEALTH_SCRIPTS_ENDPOINT = "/deviceManagement/deviceHealthScripts";

/** Skip reasons of Get-IntuneProactiveRemediationAvailability in the PowerShell module. */
export const REMEDIATION_UNAVAILABLE_REASONS = {
  permissions: "Insufficient permissions to access device health scripts.",
  featureUnavailable: "Device health scripts are not available in this tenant.",
} as const;

/** Template fields that are not part of the create body. */
const NON_BODY_FIELDS = [
  "_remediationFilePath",
  "id",
  "createdDateTime",
  "lastModifiedDateTime",
  "version",
  "assignments",
  "highestAvailableVersion",
  "deviceHealthScriptType",
  "detectionScriptFile",
  "remediationScriptFile",
] as const;

/**
 * Find the remediation template of a task, by file path or by name.
 */
export function findRemediationTemplate(task: HydrationTask): RemediationTemplate | undefined {
  const templates = getCachedTemplates("remediations") as RemediationTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._remediationFilePath === task.templatePath) ||
      namesMatch(template.displayName, task.itemName)
  );
}

/**
 * The skip reason when the device health scripts list could not be read because the
 * tenant does not offer the feature or the user cannot read it (HTTP 403 or 404), as the
 * module's availability probe decides. Any other failure returns undefined.
 */
export function getRemediationUnavailableReason(context: ExecutionContext): string | undefined {
  if (context.cachedDeviceHealthScripts) return undefined;
  const message = context.prefetchErrors?.cachedDeviceHealthScripts;
  if (message === undefined) return undefined;
  const status = context.prefetchErrorStatuses?.cachedDeviceHealthScripts;
  if (status === 403 || /forbidden|access denied|insufficient privileges|insufficient permission/i.test(message)) {
    return REMEDIATION_UNAVAILABLE_REASONS.permissions;
  }
  if (status === 404 || /license|not enabled|not found/i.test(message)) {
    return REMEDIATION_UNAVAILABLE_REASONS.featureUnavailable;
  }
  return undefined;
}

/**
 * The create body of a remediation template: the template without the file fields and
 * read-only fields, unassigned, not global, with the Default scope tag when it has none.
 */
export function buildRemediationBody(template: RemediationTemplate): Record<string, unknown> {
  const body: Record<string, unknown> = { ...template };
  for (const field of NON_BODY_FIELDS) delete body[field];
  body["@odata.type"] = "#microsoft.graph.deviceHealthScript";
  body.isGlobalScript = false;
  if (!Array.isArray(body.roleScopeTagIds)) body.roleScopeTagIds = ["0"];
  if (!template.remediationScriptContent) delete body.remediationScriptContent;
  return body;
}

function withoutImportPrefix(name: string): string {
  return name.startsWith(IMPORT_PREFIX) ? name.slice(IMPORT_PREFIX.length) : name;
}

/**
 * Execute a Windows remediation task (create or delete)
 */
export async function executeRemediationTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver: marker and template name must both match.
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  const unavailableReason = getRemediationUnavailableReason(context);
  if (unavailableReason) {
    console.warn(`[Remediation Task] Skipping "${task.itemName}" - ${unavailableReason}`);
    return { task, success: false, skipped: true, skipKind: "blocked", error: unavailableReason };
  }

  const template = findRemediationTemplate(task);
  if (!template) {
    console.error(`[Remediation Task] Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const displayName = template.displayName;

  try {
    // Same lookup as the module: only a kit remediation (marker in the description) matches,
    // by the prefixed name and, outside strict prefix mode, by the legacy unprefixed name.
    const scripts = requireTenantCache(context, "cachedDeviceHealthScripts");
    const tagged = scripts.filter((script) => hasHydrationMarker(script.description));
    const getName = (script: { displayName?: string }) => script.displayName;
    const legacyName = withoutImportPrefix(displayName);
    const existing =
      findExistingByName(tagged, displayName, getName) ??
      (!isStrictPrefix() && legacyName !== displayName ? findExistingByName(tagged, legacyName, getName) : undefined);
    if (existing) {
      console.log(`[Remediation Task] Remediation already exists, skipping: "${displayName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    if (context.isPreview) {
      return { task, success: true, skipped: false };
    }

    const created = await context.client.post<{ id: string }>(DEVICE_HEALTH_SCRIPTS_ENDPOINT, buildRemediationBody(template));
    scripts.push({ id: created.id, displayName, description: template.description });
    return { task, success: true, skipped: false, createdId: created.id };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Remediation Task] Failed to create remediation: "${displayName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}
