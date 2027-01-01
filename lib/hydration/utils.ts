/* oxlint-disable react-doctor/async-await-in-loop -- wait loops intentionally poll pause/cancel state sequentially. */
/**
 * Hydration Engine Utilities
 * Common utility functions used across the hydration engine
 */

import { findBaselineTemplateForTask } from "@/lib/templates/baselineLookup";
import { policyRequiresPremiumP2 } from "@/lib/graph/conditionalAccessP2";
import {
  getAllTemplateCacheKeys,
  getCachedTemplates,
  type BaselinePolicy,
  type CISBaselinePolicy,
  type CloudPkiTemplate,
  type SecurityBaselineTemplate,
  type WindowsUpdateTemplate,
} from "@/lib/templates/loader";
import { namesMatch } from "@/lib/utils/hydrationMarker";
import type { ActivityMessage, HydrationTask } from "@/types/hydration";
import type { CISPolicyType, ExecutionContext, ExecutionResult, TenantCacheKey } from "./types";
import { markTaskSkipped } from "./taskTransitions";

export const LICENSE_SKIP_REASONS = {
  conditionalAccess: "No Entra ID Premium (P1) license",
  premiumP2: "Requires Premium P2 license",
  driverUpdate: "No Windows Driver Update license (Windows E3/E5, Microsoft 365 E3/E5, etc.)",
  // The skip reason of Import-IntuneRemediation in the PowerShell module.
  remediation: "Missing Windows Remediations license (requires Windows Enterprise E3/E5, Education A3/A5, or VDA)",
  // The skip reason of Import-IntuneWindowsUpdatePolicy in the PowerShell module.
  windowsAutopatch:
    "Missing Windows Autopatch license (requires Windows Enterprise E3/E5, Education A3/A5, Microsoft 365 Business Premium, or Microsoft 365 F3)",
  // The skip reason of Import-IntuneCloudPki in the PowerShell module.
  cloudPki:
    "Microsoft Cloud PKI license is missing (Cloud PKI add-on or Microsoft 365 E5 required)",
  // The skip reason of Import-IntuneBaseline for EPM templates in the PowerShell module.
  endpointPrivilegeManagement:
    "Missing Endpoint Privilege Management license (requires the Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5)",
  // The skip reason of Import-IntuneBaseline for the Defender for Endpoint security baseline in the PowerShell module.
  defenderForEndpoint:
    "Missing Microsoft Defender for Endpoint license (requires Defender for Endpoint Plan 1 or Plan 2, Defender for Business, or a suite that includes one)",
} as const;

/** Base template ID of the Microsoft Defender for Endpoint security baseline (any version), as in Import-IntuneBaseline. */
export const DEFENDER_FOR_ENDPOINT_BASELINE_TEMPLATE_BASE_ID = "49b8320f-e179-472e-8e2c-2fde00289ca2";

/**
 * Find the Microsoft security baseline template of a task, by file path or by name.
 */
export function findSecurityBaselineTemplate(task: HydrationTask): SecurityBaselineTemplate | undefined {
  const templates = getCachedTemplates("securityBaselines") as SecurityBaselineTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._securityBaselineFilePath === task.templatePath) ||
      namesMatch(template.name, task.itemName)
  );
}

/**
 * Whether a security baseline template is the Microsoft Defender for Endpoint baseline,
 * which needs a Defender for Endpoint license. Matches the module: the baseline template ID
 * with any version suffix.
 */
export function isDefenderForEndpointBaseline(template: { templateReference?: unknown }): boolean {
  const reference = template.templateReference as { templateId?: unknown } | null | undefined;
  const templateId = typeof reference?.templateId === "string" ? reference.templateId : "";
  return templateId.startsWith(`${DEFENDER_FOR_ENDPOINT_BASELINE_TEMPLATE_BASE_ID}_`);
}

/**
 * Skip reason for Cloud PKI create tasks when the Cloud PKI license is missing or could not be verified.
 * Fails closed: returns a reason unless `hasCloudPkiLicense` is explicitly `true`.
 */
export function getCloudPkiLicenseSkipReason(context: ExecutionContext): string | undefined {
  if (context.hasCloudPkiLicense === true) return undefined;
  if (context.cloudPkiLicenseError) {
    return `The Microsoft Cloud PKI license could not be verified (${context.cloudPkiLicenseError}). Nothing was created`;
  }
  return LICENSE_SKIP_REASONS.cloudPki;
}

/**
 * Whether a task creates a driver update profile. The template's policy type decides,
 * the same value that routes the create. The name is used when no template is found.
 */
function isDriverUpdateTask(task: HydrationTask, context: ExecutionContext): boolean {
  if (task.category === "baseline") {
    const template = findBaselineTemplate(task, context);
    if (template) return getOIBPolicyType(template) === "DriverUpdateProfiles";
  }
  const name = task.itemName.toLowerCase();
  return name.includes("wufb drivers") || name.includes("driver update");
}

/**
 * License check before a create is dispatched, used by the batch and the sequential path.
 * Returns the skip reason when the tenant does not have the license that the object needs.
 * Delete is not checked, so existing kit objects can be removed after a license change.
 */
export function getLicenseSkipReason(task: HydrationTask, context: ExecutionContext): string | undefined {
  if (task.operation !== "create") return undefined;

  if (task.category === "conditionalAccess") {
    if (context.hasConditionalAccessLicense === false) return LICENSE_SKIP_REASONS.conditionalAccess;
    if (context.hasPremiumP2License === false) {
      const templates = getCachedTemplates("conditionalAccess");
      const template = Array.isArray(templates)
        ? (templates as Array<{ displayName?: string; conditions?: Record<string, unknown> }>).find(
            (policy) => policy.displayName === task.itemName
          )
        : undefined;
      if (template && policyRequiresPremiumP2(template)) return LICENSE_SKIP_REASONS.premiumP2;
    }
  }

  if (context.hasWindowsDriverUpdateLicense === false && isDriverUpdateTask(task, context)) {
    return LICENSE_SKIP_REASONS.driverUpdate;
  }

  if (task.category === "remediations" && context.hasWindowsRemediationLicense === false) {
    return LICENSE_SKIP_REASONS.remediation;
  }

  if (task.category === "windowsUpdates" && context.hasWindowsAutopatchLicense === false) {
    return LICENSE_SKIP_REASONS.windowsAutopatch;
  }

  if (task.category === "cloudPki" && context.hasCloudPkiLicense === false) {
    return getCloudPkiLicenseSkipReason(context);
  }

  if (
    task.category === "endpointPrivilegeManagement" &&
    context.hasEndpointPrivilegeManagementLicense === false
  ) {
    return LICENSE_SKIP_REASONS.endpointPrivilegeManagement;
  }

  // Only the Defender for Endpoint baseline is gated; the Microsoft 365 Apps baseline needs Intune only.
  if (task.category === "securityBaselines" && context.hasDefenderForEndpointLicense === false) {
    const template = findSecurityBaselineTemplate(task);
    if (template && isDefenderForEndpointBaseline(template)) return LICENSE_SKIP_REASONS.defenderForEndpoint;
  }
  return undefined;
}

/**
 * Policy type of a baseline template: a CIS policy type, or App Protection.
 */
export type BaselinePolicyType = CISPolicyType | "AppProtection";

/**
 * Find the OpenIntuneBaseline template of a task: by the task's file path when it has one,
 * otherwise by name (see findBaselineTemplateForTask).
 */
export function findBaselineTemplate(task: HydrationTask, context: ExecutionContext): BaselinePolicy | undefined {
  const templates = context.cachedBaselineTemplates || getCachedTemplates("baseline");
  if (!Array.isArray(templates)) return undefined;
  return findBaselineTemplateForTask(templates as BaselinePolicy[], task);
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
 * Find the Cloud PKI template of a task, by file path or by name.
 */
export function findCloudPkiTemplate(task: HydrationTask): CloudPkiTemplate | undefined {
  const templates = getCachedTemplates("cloudPki") as CloudPkiTemplate[] | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined && template._cloudPkiFilePath === task.templatePath) ||
      namesMatch(template.displayName, task.itemName)
  );
}

/**
 * Find the CIS baseline template of a task. CIS templates are cached under keys like
 * "cisBaseline-cis-windows-11,cis-browser", so every CIS cache key is searched.
 */
export function findCISBaselineTemplate(task: HydrationTask): CISBaselinePolicy | undefined {
  const lookupKey = task.templatePath || task.itemName;
  const cacheKeys = getAllTemplateCacheKeys().filter((key) => key.startsWith("intune-hydration-templates-cisBaseline"));
  for (const key of cacheKeys) {
    const cached = getCachedTemplates(key.replace("intune-hydration-templates-", ""));
    if (!Array.isArray(cached)) continue;
    const template = (cached as CISBaselinePolicy[]).find(
      (policy) => policy._cisFilePath === lookupKey || (policy.name || policy.displayName) === lookupKey
    );
    if (template) return template;
  }
  return undefined;
}

/**
 * Policy type of an OpenIntuneBaseline template, from the manifest folder (_oibPolicyType).
 * Returns undefined when the folder is not known.
 */
export function getOIBPolicyType(template: { _oibPolicyType?: unknown }): BaselinePolicyType | undefined {
  switch (template._oibPolicyType) {
    case "AppProtection":
      return "AppProtection";
    case "SettingsCatalog":
      return "SettingsCatalog";
    case "DeviceConfiguration":
    case "UpdatePolicies": // WUfB rings use the deviceConfigurations endpoint
      return "DeviceConfiguration";
    case "DriverUpdateProfiles":
      return "DriverUpdateProfiles";
    case "V2Compliance":
      return "V2Compliance";
    case "CompliancePolicies": // The baseline executor creates these as deviceCompliancePolicies
      return "V1Compliance";
    default:
      return undefined;
  }
}

/**
 * Display labels for the prefetched tenant caches.
 */
export const TENANT_CACHE_LABELS: Record<TenantCacheKey, string> = {
  cachedIntuneGroups: "groups",
  cachedFilters: "device filters",
  cachedAppProtectionPolicies: "App Protection policies",
  cachedConditionalAccessPolicies: "Conditional Access policies",
  cachedNotificationTemplates: "notification templates",
  cachedCompliancePolicies: "Compliance policies",
  cachedV2CompliancePolicies: "V2 Compliance policies",
  cachedSettingsCatalogPolicies: "Settings Catalog policies",
  cachedDeviceConfigurations: "Device Configurations",
  cachedCloudCertificationAuthorities: "Cloud PKI certification authorities",
  cachedDriverUpdateProfiles: "Driver Update profiles",
  cachedGroupPolicyConfigurations: "Administrative Templates",
  cachedSecurityIntents: "Endpoint Security profiles",
  cachedDeviceHealthScripts: "Windows Remediations",
  cachedFeatureUpdateProfiles: "Windows feature update profiles",
  cachedQualityUpdatePolicies: "Windows quality update policies",
};

/**
 * Get a prefetched tenant cache for a create existence check.
 * Throws when the cache was not loaded, so the caller does not create an object
 * without a duplicate check.
 */
export function requireTenantCache<K extends TenantCacheKey>(
  context: ExecutionContext,
  key: K
): NonNullable<ExecutionContext[K]> {
  const cache = context[key];
  if (cache) {
    return cache as NonNullable<ExecutionContext[K]>;
  }
  const reason = context.prefetchErrors?.[key];
  throw new Error(
    `Could not read the existing ${TENANT_CACHE_LABELS[key]} from the tenant${reason ? ` (${reason})` : ""}. ` +
      "The task did not run, to prevent a duplicate object."
  );
}

/**
 * Find an existing tenant object by name: exact (case-insensitive) match first,
 * then a punctuation-tolerant match. Partial matches are not used.
 */
export function findExistingByName<T>(
  items: T[],
  name: string,
  getName: (item: T) => string | undefined
): T | undefined {
  return findByNamePrecedence(items, name, normalizeName(name), getName, false);
}

/**
 * Sleep utility for delays between tasks
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ExecutionControlAccessors {
  shouldPause?: () => boolean;
  shouldCancel?: () => boolean;
  /**
   * Called with true when the engine starts to wait because the run is paused, and with
   * false when that wait ends. Only real waits are reported, so a pause that the run
   * never reached (for example, during the last task) is not recorded.
   */
  onPauseWait?: (waiting: boolean) => void;
}

export async function waitWhilePaused(
  controls: ExecutionControlAccessors,
  pollMs = 250
): Promise<"resumed" | "cancelled"> {
  if (controls.shouldPause?.() && !controls.shouldCancel?.()) {
    controls.onPauseWait?.(true);
    try {
      while (controls.shouldPause?.()) {
        if (controls.shouldCancel?.()) {
          return "cancelled";
        }

        await sleep(pollMs);
      }
    } finally {
      controls.onPauseWait?.(false);
    }
  }

  if (controls.shouldCancel?.()) {
    return "cancelled";
  }

  return "resumed";
}

export async function sleepWithExecutionControl(
  ms: number,
  controls: ExecutionControlAccessors,
  pollMs = 250
): Promise<"completed" | "cancelled"> {
  let remainingMs = ms;

  while (remainingMs > 0) {
    if (controls.shouldCancel?.()) {
      return "cancelled";
    }

    if (controls.shouldPause?.()) {
      const pauseResult = await waitWhilePaused(controls, pollMs);
      if (pauseResult === "cancelled") {
        return "cancelled";
      }
      continue;
    }

    const waitMs = Math.min(remainingMs, pollMs);
    await sleep(waitMs);
    remainingMs -= waitMs;
  }

  if (controls.shouldCancel?.()) {
    return "cancelled";
  }

  if (controls.shouldPause?.()) {
    const pauseResult = await waitWhilePaused(controls, pollMs);
    if (pauseResult === "cancelled") {
      return "cancelled";
    }
  }

  return "completed";
}

/**
 * Check if a string contains characters that break OData $filter on Graph API
 * Square brackets, colons, and other special chars cause InternalServerError
 * on the configurationPolicies endpoint
 */
export function hasODataUnsafeChars(value: string): boolean {
  return /[\[\]:{}#@!$&*+]/.test(value);
}

/**
 * Normalize a policy/object name for tolerant comparison:
 * lowercase, punctuation (colons, all quote styles, ellipses) replaced with
 * spaces, whitespace collapsed. Helps match names that differ only in
 * punctuation (e.g., "Network security LAN Manager" vs "Network security: LAN Manager").
 */
export function normalizeName(name: string | undefined | null): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/[:'""`''\u2018\u2019\u201C\u201D]/g, " ")
    .replace(/\.{2,}|\u2026/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBidirectionalPartialMatch(name: string, target: string): boolean {
  return name.includes(target) || target.includes(name);
}

/**
 * Find an item by bidirectional partial name match, but ONLY when the match is
 * unambiguous (exactly one candidate matches). Picking the first of several
 * partial matches can resolve to the WRONG object (e.g., target "Security"
 * matching both "Security" variants and "Security Baseline"). Empty names are
 * excluded because "".includes() / includes("") would match everything.
 */
export function findUniquePartialMatch<T>(
  items: T[] | undefined,
  normalizedTarget: string,
  getName: (item: T) => string | undefined
): T | undefined {
  if (!items || !normalizedTarget) return undefined;
  const matches = items.filter((item) => {
    const normalizedName = normalizeName(getName(item));
    if (!normalizedName) return false;
    return isBidirectionalPartialMatch(normalizedName, normalizedTarget);
  });
  if (matches.length > 1) {
    console.warn(
      `[Hydration] Ambiguous partial match for "${normalizedTarget}" (${matches.length} candidates) - skipping partial match for safety`
    );
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Find an item by name with explicit precedence:
 * exact (case-insensitive) > normalized (punctuation-tolerant) > unique partial match.
 */
export function findByNamePrecedence<T>(
  items: T[] | undefined,
  nameToFind: string,
  normalizedNameToFind: string,
  getName: (item: T) => string | undefined,
  allowPartialMatch = true
): T | undefined {
  if (!items) return undefined;
  const lowerNameToFind = nameToFind.toLowerCase();
  const exact = items.find((item) => getName(item)?.toLowerCase() === lowerNameToFind);
  if (exact) return exact;
  const normalized = items.find(
    (item) => normalizeName(getName(item)) === normalizedNameToFind
  );
  if (normalized) return normalized;
  return allowPartialMatch
    ? findUniquePartialMatch(items, normalizedNameToFind, getName)
    : undefined;
}

/**
 * Check if an object contains secret placeholders
 * Used to warn users that secrets need manual configuration
 */
export function containsSecretPlaceholders(obj: unknown): boolean {
  if (obj === null || obj === undefined) {
    return false;
  }

  if (typeof obj === "string") {
    // Check for common placeholder patterns
    const placeholders = ["<YOUR", "YOUR_", "PLACEHOLDER", "CHANGE_ME", "TODO"];
    const upper = obj.toUpperCase();
    return placeholders.some(p => upper.includes(p));
  }

  if (Array.isArray(obj)) {
    return obj.some((item) => containsSecretPlaceholders(item));
  }

  if (typeof obj === "object") {
    const record = obj as Record<string, unknown>;
    // Check if this is a password setting
    const settingDefId = record.settingDefinitionId as string || "";
    const isPasswordSetting = settingDefId.toLowerCase().includes("password") ||
      settingDefId.toLowerCase().includes("secret");

    if (isPasswordSetting) {
      // Check the value for placeholders
      const value = record.simpleSettingValue || record.value;
      if (containsSecretPlaceholders(value)) {
        return true;
      }
    }

    // Recursively check all values
    return Object.values(record).some(v => containsSecretPlaceholders(v));
  }

  return false;
}

/**
 * Determine if a setting definition ID represents an actual secret/credential field
 * that should be converted to SecretSettingValue type
 *
 * Rules:
 * 1. Must contain 'password', 'secret', 'credential', 'psk', 'key', 'token', or 'pin'
 * 2. Must NOT be a policy/configuration setting (like password requirements)
 * 3. Must NOT be a display/UI setting (like "show password")
 */
export function isActualSecretField(settingDefId: string): boolean {
  const lower = settingDefId.toLowerCase();

  // Patterns that indicate actual credential/secret VALUE fields
  const secretPatterns = [
    /_password$/,           // Ends with _password
    /password$/,            // Ends with password (e.g., networkpassword)
    /_pskvalue/,            // WiFi PSK
    /_secretkey/,           // Secret keys
    /_sharedkey/,           // Shared keys
    /_preSharedKey/i,       // Pre-shared keys
    /wifi.*password/i,      // WiFi passwords
    /network.*key/i,        // Network keys
    /network.*password/i,   // Network passwords (Cloud Remediation)
    /vpn.*secret/i,         // VPN secrets
    /_passphrase/,          // Passphrases
  ];

  // Patterns that should NOT trigger secret conversion (settings ABOUT passwords, not password values)
  const excludePatterns = [
    /passwordprotected/i,   // Settings about password-protected files
    /passwordrequired/i,    // Whether password is required
    /passwordexpir/i,       // Password expiration settings
    /passwordlength/i,      // Password length requirements
    /passwordquality/i,     // Password quality settings
    /passwordhistory/i,     // Password history settings
    /encryptiontype/i,      // Encryption type settings
    /encryptionstore/i,     // Encryption store settings (e.g., networkpasswordencryptionstore)
  ];

  // If it matches an exclude pattern, it's not a secret field
  if (excludePatterns.some(p => p.test(lower))) {
    return false;
  }

  // If it matches a secret pattern, it is a secret field
  return secretPatterns.some(p => p.test(lower));
}

/** Emit a status update for the dashboard activity log. */
export function emitStatus(
  context: ExecutionContext,
  message: string,
  type: ActivityMessage["type"] = "info",
  category?: string,
  idPrefix = "status"
): void {
  context.onStatusUpdate?.({
    id: `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date(),
    message,
    type,
    ...(category !== undefined ? { category } : {}),
  });
}

/** Build a successful create ExecutionResult, omitting undefined optional fields. */
export function buildCreatedTaskResult(
  task: HydrationTask,
  createdId?: string,
  warning?: string
): ExecutionResult {
  return {
    task,
    success: true,
    skipped: false,
    ...(createdId !== undefined ? { createdId } : {}),
    ...(warning !== undefined ? { warning } : {}),
  };
}

/** Mark prepared pending/running tasks as cancelled and emit completion events. */
export function markPreparedTasksCancelled(
  items: Array<{ task: HydrationTask }>,
  results: ExecutionResult[],
  context: ExecutionContext
): void {
  const cancelledAt = new Date();

  for (const { task } of items) {
    if (task.status !== "pending" && task.status !== "running") continue;
    task.startTime ??= cancelledAt;
    task.endTime = cancelledAt;
    markTaskSkipped(task, "cancelled", "Cancelled");
    results.push({ task, success: false, skipped: true, skipKind: "cancelled", error: "Cancelled" });
    context.onTaskComplete?.(task);
  }
}

/** Mark all remaining pending tasks as cancelled. */
export function markPendingTasksCancelled(
  tasks: HydrationTask[],
  results: ExecutionResult[],
  context: ExecutionContext
): void {
  const pendingTasks: Array<{ task: HydrationTask }> = [];
  for (const task of tasks) {
    if (task.status === "pending") pendingTasks.push({ task });
  }
  markPreparedTasksCancelled(pendingTasks, results, context);
}
