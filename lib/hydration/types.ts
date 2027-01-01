/**
 * Hydration Engine Types
 * Shared types and interfaces for the hydration execution engine
 */

import type { GraphClient } from "@/lib/graph/client";
import type { ActivityMessage, HydrationTask, OperationMode, BatchProgress, TaskCategory, CISCategoryId, BaselineSelection, CategorySelections, SkipKind } from "@/types/hydration";
import type {
  DeviceGroup,
  DeviceFilter,
  TenantAppProtectionPolicy,
} from "@/types/graph";
import type { BaselinePolicy } from "@/lib/templates/loader";
import type { TenantCloudCertificationAuthority } from "@/lib/templates/cloudPkiTypes";
import type { Win32LobApp } from "@/lib/graph/win32Apps";
import type { TenantNotificationTemplate } from "@/lib/graph/notifications";

/**
 * Immutable run configuration established before task execution begins.
 */
export interface ExecutionRunConfig {
  client: GraphClient;
  /** Tenant ID established by the authenticated wizard session. */
  tenantId?: string;
  operationMode: OperationMode;
  isPreview: boolean;
  stopOnFirstError: boolean;
  /** Create runs only: update existing kit objects that differ from the template (updateResolver.ts). */
  updateExisting?: boolean;
  /**
   * The import prefix and strict matching that the caller expects. configureImportPrefix
   * (hydrationMarker.ts) sets the configuration before the task queue is built; executeTasks
   * fails before any request when a value given here is different.
   */
  importPrefix?: string;
  strictPrefix?: boolean;
}

/**
 * UI progress and lifecycle callbacks invoked during execution.
 */
export interface ExecutionCallbacks {
  onSequentialTask?: (task: HydrationTask) => void;
  onTaskStart?: (task: HydrationTask) => void;
  onTaskComplete?: (task: HydrationTask) => void;
  onTaskError?: (task: HydrationTask, error: Error) => void;
  onBatchProgress?: (progress: BatchProgress) => void;
  /** Callback for activity/status updates shown in UI */
  onStatusUpdate?: (message: ActivityMessage) => void;
}

/**
 * Cooperative pause and cancellation controls bridged from the execution host.
 */
export interface ExecutionControls {
  shouldCancel?: () => boolean;
  shouldPause?: () => boolean;
  /** Request that the execution host pause the active run (for example when sign-in expires). */
  onPauseRequested?: () => void;
  /** Reports the start (true) and end (false) of a real engine wait while paused. */
  onPauseWait?: (waiting: boolean) => void;
}

/**
 * Pre-fetched tenant object caches and fail-closed prefetch error maps.
 */
export interface ExecutionTenantCaches {
  cachedAppProtectionPolicies?: TenantAppProtectionPolicy[];
  cachedIntuneGroups?: DeviceGroup[];
  cachedFilters?: DeviceFilter[];
  cachedWin32LobApps?: Win32LobApp[];
  /** Cached Settings Catalog policies (fetched once, reused across existence & delete checks). */
  cachedSettingsCatalogPolicies?: Array<{ id: string; name: string; description?: string }>;
  /** Cached Driver Update Profiles. */
  cachedDriverUpdateProfiles?: Array<{ id: string; displayName: string; description?: string }>;
  /** Cached V2 Compliance policies (Settings Catalog compliance format used by OIB/CIS). */
  cachedV2CompliancePolicies?: Array<{ id: string; name: string; description?: string }>;
  /** Cached legacy V1 compliance policies. */
  cachedCompliancePolicies?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached conditional access policies. Delete re-reads state before deleting. */
  cachedConditionalAccessPolicies?: Array<{ id: string; displayName?: string; state?: string }>;
  /** Cached notification message templates (marker lives in displayName). */
  cachedNotificationTemplates?: TenantNotificationTemplate[];
  /** Cached device configurations (Health Monitoring, Cloud PKI profiles, OMA-URI, etc.). */
  cachedDeviceConfigurations?: Array<{ id: string; displayName?: string; description?: string; "@odata.type"?: string }>;
  /** Cached Cloud PKI certification authorities (root and issuing CAs). */
  cachedCloudCertificationAuthorities?: TenantCloudCertificationAuthority[];
  /** Cached group policy configurations (Administrative Templates / ADMX). */
  cachedGroupPolicyConfigurations?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached device health scripts (Windows Remediations). */
  cachedDeviceHealthScripts?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached Windows feature update profiles. */
  cachedFeatureUpdateProfiles?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached Windows quality update policies (standard and hotpatch). */
  cachedQualityUpdatePolicies?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached security intents for baseline/CIS endpoint security policies. */
  cachedSecurityIntents?: Array<{ id: string; displayName?: string; description?: string }>;
  /** Cached baseline templates for batch creation. */
  cachedBaselineTemplates?: BaselinePolicy[];
  /**
   * Reasons why a tenant cache prefetch failed. A failed cache stays unset, so a task
   * that needs it fails instead of creating an object without a duplicate check.
   */
  prefetchErrors?: Partial<Record<TenantCacheKey, string>>;
  /** HTTP status of a failed tenant cache prefetch, when Graph returned one. */
  prefetchErrorStatuses?: Partial<Record<TenantCacheKey, number>>;
}

/**
 * Lazy per-run sideband lookups shared across tasks in a single run.
 */
export interface ExecutionRuntimeState {
  /**
   * The Intune Provisioning Client service principal, read one time per run by the first group
   * that needs it as an owner. `error` is the reason when it could not be read or created.
   */
  groupOwnerServicePrincipal?: { id: string } | { error: string };
  /**
   * Apple Business Manager enrollment token ids, read one time per run. Only ids are kept.
   * `error` is the Graph message when depOnboardingSettings could not be read.
   */
  depOnboardingSettings?: { tokens: Array<{ id: string }> } | { error: string };
  /** True after the run has already logged that no ABM token exists. */
  depTokenSkipAnnounced?: boolean;
}

/**
 * Tenant license entitlement flags used to skip unlicensed features cleanly.
 */
export interface ExecutionLicenseFlags {
  hasConditionalAccessLicense?: boolean;
  hasPremiumP2License?: boolean;
  hasWindowsDriverUpdateLicense?: boolean;
  hasWindowsRemediationLicense?: boolean;
  hasWindowsAutopatchLicense?: boolean;
  /** Cloud PKI fails closed: only `true` permits creates; `undefined` is verified before create. */
  hasCloudPkiLicense?: boolean;
  /** Reason the Cloud PKI license check could not read tenant service plans (fail closed). */
  cloudPkiLicenseError?: string;
  hasEndpointPrivilegeManagementLicense?: boolean;
  hasDefenderForEndpointLicense?: boolean;
}

/**
 * Task execution context composed from cohesive run-config, callback, control,
 * tenant-cache, runtime-state, and license-entitlement interfaces.
 */
export interface ExecutionContext
  extends ExecutionRunConfig,
    ExecutionCallbacks,
    ExecutionControls,
    ExecutionTenantCaches,
    ExecutionRuntimeState,
    ExecutionLicenseFlags {}

/**
 * Execution context fields that hold existing tenant objects, used for existence checks.
 */
export type TenantCacheKey =
  | "cachedIntuneGroups"
  | "cachedFilters"
  | "cachedAppProtectionPolicies"
  | "cachedConditionalAccessPolicies"
  | "cachedNotificationTemplates"
  | "cachedCompliancePolicies"
  | "cachedV2CompliancePolicies"
  | "cachedSettingsCatalogPolicies"
  | "cachedDeviceConfigurations"
  | "cachedCloudCertificationAuthorities"
  | "cachedDriverUpdateProfiles"
  | "cachedGroupPolicyConfigurations"
  | "cachedDeviceHealthScripts"
  | "cachedFeatureUpdateProfiles"
  | "cachedQualityUpdatePolicies"
  | "cachedSecurityIntents";

/**
 * Task execution result
 */
interface ExecutionResultBase {
  task: HydrationTask;
  success: boolean;
  error?: string;
  /** HTTP status and Graph error code, when a Graph response caused the failure or the skip. */
  errorStatus?: number;
  errorCode?: string;
  warning?: string;
  createdId?: string;
  /** Win32 app creates only: the apps that the create made, the published one included. */
  attempts?: number;
}

export type ExecutionResult =
  | (ExecutionResultBase & { skipped: false; skipKind?: never })
  | (ExecutionResultBase & { skipped: true; skipKind: SkipKind });

/**
 * CIS Policy type detection result
 */
export type CISPolicyType =
  | "SettingsCatalog"           // configurationPolicies - Settings Catalog (default)
  | "V2Compliance"              // compliancePolicies - Settings Catalog compliance
  | "V1Compliance"              // deviceCompliancePolicies - Legacy compliance
  | "DeviceConfiguration"       // deviceConfigurations - OMA-URI custom policies
  | "GroupPolicyConfiguration"  // groupPolicyConfigurations - Administrative Templates / ADMX
  | "DriverUpdateProfiles"      // windowsDriverUpdateProfiles - Driver update profiles
  | "SecurityIntent";           // intents - Security baseline intents (deprecated)

/**
 * Options for building the task queue
 */
export interface BuildTaskQueueOptions {
  selectedCategories: TaskCategory[];
  operationMode: OperationMode;
  selectedCISCategories?: CISCategoryId[] | undefined;
  baselineSelection?: BaselineSelection | undefined;
  categorySelections?: CategorySelections | undefined;
  shouldCancel?: (() => boolean) | undefined;
  onProgress?: ((message: string, type?: ActivityMessage["type"]) => void) | undefined;
}
