/**
 * Type definitions for Intune Hydration Kit application
 */

import { PrerequisiteCheckResult } from "./prerequisites";
import type { AutopilotBrandingCustomization } from "./win32";

export const CLOUD_ENVIRONMENTS = ["global"] as const;

export type CloudEnvironment = (typeof CLOUD_ENVIRONMENTS)[number];

export const OPERATION_MODES = ["create", "delete"] as const;

export type OperationMode = (typeof OPERATION_MODES)[number];

export const TASK_STATUSES = [
  "pending",
  "running",
  "success",
  "failed",
  "skipped",
] as const;

export const NON_SKIPPED_TASK_STATUSES = [
  "pending",
  "running",
  "success",
  "failed",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const SKIP_KINDS = ["noOp", "blocked", "cancelled"] as const;

export type SkipKind = (typeof SKIP_KINDS)[number];

export const EXECUTION_OUTCOMES = [
  "succeeded",
  "completedWithIssues",
  "cancelled",
  "failed",
] as const;

export const REPORTABLE_EXECUTION_OUTCOMES = [
  "succeeded",
  "completedWithIssues",
  "cancelled",
] as const;

export const ACTIVITY_MESSAGE_TYPES = [
  "info",
  "progress",
  "success",
  "warning",
  "error",
] as const;

export type ActivityMessageType = (typeof ACTIVITY_MESSAGE_TYPES)[number];

/** Activity message shown in the execution dashboard log. */
export interface ActivityMessage {
  id: string;
  timestamp: Date;
  message: string;
  type: ActivityMessageType;
  /** Optional category for grouping (for example "prefetch", "delete", "create"). */
  category?: string;
}

export type ExecutionOutcome = (typeof EXECUTION_OUTCOMES)[number];
export type ReportableExecutionOutcome = (typeof REPORTABLE_EXECUTION_OUTCOMES)[number];

export const TASK_CATEGORIES = [
  "groups",
  "filters",
  "compliance",
  "appProtection",
  "win32Apps",
  "conditionalAccess",
  "enrollment",
  "notification",
  "baseline",
  "cisBaseline",
  "appleUpdates",
  "remediations",
  "securityBaselines",
  "endpointPrivilegeManagement",
  "maintenanceWindows",
  "windowsUpdates",
  "cloudPki",
] as const;

export type TaskCategory = (typeof TASK_CATEGORIES)[number];

export interface TaskMatchEvidence {
  id: string;
  name: string;
  matchType: "exact" | "normalized";
  portalUrl?: string;
}

export interface TaskDriftEvidence {
  status: "matches" | "different" | "notChecked";
  differences: string[];
  reason?: string;
}

/**
 * Update of an existing kit object in a create run with "Update existing kit objects".
 * A task with this evidence and status "success" updated the object (applied: true), or
 * would update it in preview (applied: false).
 */
export interface TaskUpdateEvidence {
  objectId: string;
  applied: boolean;
  /** Readable per-setting differences that the update changes. */
  differences: string[];
}

/** The object that a successful live create made. The admin portal link uses it. */
export interface TaskCreatedObject {
  id: string;
  /** OpenIntuneBaseline policy type (`_oibPolicyType`). Baseline tasks only. */
  policyType?: string;
}

export interface RunProvenance {
  runId: string;
  appVersion: string;
  baselineVersion: string;
  baselineSourceSha: string;
}

interface HydrationTaskBase {
  id: string;
  category: TaskCategory;
  operation: OperationMode;
  itemName: string;
  templatePath?: string;
  match?: TaskMatchEvidence;
  drift?: TaskDriftEvidence;
  update?: TaskUpdateEvidence;
  createdObject?: TaskCreatedObject;
  /**
   * Create tasks of the Autopilot Branding app only: the user customization of its configuration.
   * A retry or resume copies it, so the new run uploads a package with the same configuration.
   */
  autopilotBranding?: AutopilotBrandingCustomization;
  /**
   * Create tasks of a WinGet Win32 app only: the pinned WinGet version. Absent means the latest
   * version. A retry or resume copies it, so the new run pins the same version.
   */
  wingetVersion?: string;
  error?: string;
  /** HTTP status of the Graph response that caused the failure or the blocked skip. */
  errorStatus?: number;
  /** Graph error code of that response. */
  errorCode?: string;
  warning?: string;
  /** Win32 app creates only: the apps that the create made, the published one included. */
  attempts?: number;
  startTime?: Date;
  endTime?: Date;
}

export type HydrationTask =
  | (HydrationTaskBase & { status: "skipped"; skipKind: SkipKind })
  | (HydrationTaskBase & {
      status: Exclude<TaskStatus, "skipped">;
      skipKind?: never;
    });

/**
 * Batch execution statistics
 */
export interface BatchExecutionStats {
  /** Batch execution setting for this run. */
  batchingEnabled: boolean;
  /** Batch size used */
  batchSize: number;
  /** Dispatched batch requests, including retry attempts. */
  batchRequestCount: number;
  /** Distinct requests submitted in batches. */
  batchedTaskCount: number;
  /** Tasks checked by the sequential executor, including skips. */
  sequentialTaskCount: number;
}

/**
 * Real-time batch progress for UI display
 */
export interface BatchProgress {
  /** Whether batch mode is active */
  isActive: boolean;
  /** Current batch number being processed (1-indexed) */
  currentBatch: number;
  /** Total number of batches */
  totalBatches: number;
  /** Number of items in current batch */
  itemsInBatch: number;
  /** API version being used (v1.0 or beta) */
  apiVersion: string;
  /** Timestamp when current batch started */
  batchStartTime?: Date;
}

export interface HydrationSummary {
  provenance?: RunProvenance;
  tenantId: string;
  tenantName?: string;
  operationMode: OperationMode;
  startTime: Date;
  endTime: Date;
  /** Active run time in milliseconds: the time from start to end without paused time. */
  duration: number;
  /** Time in milliseconds that the engine waited while the run was paused. Absent when 0. */
  pausedDuration?: number;
  stats: {
    total: number;
    created: number;
    /** Existing kit objects updated (or would update in preview). Absent when 0. */
    updated?: number;
    deleted: number;
    skipped: number;
    failed: number;
  };
  categoryBreakdown: {
    [category: string]: {
      total: number;
      success: number;
      skipped: number;
      failed: number;
    };
  };
  errors: Array<{
    task: string;
    message: string;
    timestamp: Date;
  }>;
  warnings: Array<{
    task: string;
    message: string;
    timestamp: Date;
  }>;
  /** Observed execution counts. Parallel deletes are not included in task path counts. */
  batchStats?: BatchExecutionStats;
}

export interface TenantConfig {
  tenantId: string;
  homeAccountId: string;
  tenantName?: string;
  cloudEnvironment: CloudEnvironment;
}

export interface AppSettings {
  stopOnFirstError: boolean;
  demoMode: boolean;
  /** Show a browser notification when a run finishes while the tab is hidden. */
  notifyOnCompletion: boolean;
}

/**
 * CIS Baseline category IDs for sub-selection
 */
export type CISCategoryId =
  | "cis-android"
  | "cis-apple"
  | "cis-browser"
  | "cis-windows-cis"
  | "cis-linux"
  | "cis-endpoint-security"
  | "cis-visual-studio"
  | "cis-windows-11"
  | "cis-cloud-pc";

/**
 * OpenIntuneBaseline platform IDs
 */
export type OIBPlatformId = "WINDOWS" | "MACOS" | "IOS" | "BYOD" | "WINDOWS365";

/**
 * Selected baseline policies - can select by platform or individual policies
 */
export interface BaselineSelection {
  // Selected platforms (all policies in platform will be included)
  platforms: OIBPlatformId[];
  // Individual policy paths that are selected (overrides platform selection)
  selectedPolicies: string[];
  // Individual policy paths that are excluded (even if platform is selected)
  excludedPolicies: string[];
}

/**
 * Generic selection for any category - tracks selected item names
 */
export interface CategorySelection {
  // Names of selected items within the category
  selectedItems: string[];
}

/**
 * Selection of the Win32 apps category. The Autopilot Branding app can have a customization,
 * and a WinGet app can have a pinned version.
 */
export interface Win32AppsSelection extends CategorySelection {
  /** Absent when the user did not customize the app (the prebuilt package is used). */
  autopilotBranding?: AutopilotBrandingCustomization;
  /** Pinned WinGet versions by app template ID. An app that is not in the record uses the latest version. */
  wingetVersions?: Record<string, string>;
}

/**
 * All category selections tracked in wizard state
 */
export interface CategorySelections {
  groups?: CategorySelection;
  filters?: CategorySelection;
  compliance?: CategorySelection;
  conditionalAccess?: CategorySelection;
  appProtection?: CategorySelection;
  win32Apps?: Win32AppsSelection;
  enrollment?: CategorySelection;
  notification?: CategorySelection;
  baseline?: BaselineSelection;
  cisBaseline?: CategorySelection;
  appleUpdates?: CategorySelection;
  remediations?: CategorySelection;
  securityBaselines?: CategorySelection;
  endpointPrivilegeManagement?: CategorySelection;
  maintenanceWindows?: CategorySelection;
  windowsUpdates?: CategorySelection;
  cloudPki?: CategorySelection;
}

export interface WizardState {
  currentStep: number;
  tenantConfig?: TenantConfig;
  operationMode?: OperationMode;
  isPreview: boolean;
  selectedTargets: TaskCategory[];
  selectedCISCategories: CISCategoryId[];
  categorySelections?: CategorySelections;
  baselineSelection?: BaselineSelection; // Keep for backwards compatibility
  confirmed: boolean;
  /**
   * Create runs only: update existing kit objects that differ from the template.
   * Set by the review step when the run starts, never by a saved selection.
   */
  updateExisting?: boolean;
  prerequisiteResult?: PrerequisiteCheckResult;
}
