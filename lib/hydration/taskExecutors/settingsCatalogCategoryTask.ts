/**
 * Unified Settings Catalog Category Task Executor
 * Handles create and delete operations for declarative Settings Catalog categories:
 * - Apple DDM Software Updates (`appleUpdates`)
 * - Microsoft Security Baselines (`securityBaselines`)
 * - Windows Endpoint Privilege Management (`endpointPrivilegeManagement`)
 * - Windows Update Maintenance Windows (`maintenanceWindows`)
 */

import type { HydrationTask, TaskCategory } from "@/types/hydration";
import type { ExecutionContext, ExecutionResult } from "../types";
import { executeDeleteTask } from "../deleteResolver";
import { getGraphErrorInfo } from "../graphError";
import { createSettingsCatalogPolicy } from "../policyCreators";
import {
  findTemplatePlaceholders,
  formatUnfilledPlaceholdersSkipReason,
} from "../templatePlaceholders";
import {
  LICENSE_SKIP_REASONS,
  findExistingByName,
  isDefenderForEndpointBaseline,
  requireTenantCache,
} from "../utils";
import {
  getCachedTemplates,
  type AppleUpdateTemplate,
  type EndpointPrivilegeManagementTemplate,
  type MaintenanceWindowTemplate,
  type SecurityBaselineTemplate,
} from "@/lib/templates/loader";
import { namesMatch } from "@/lib/utils/hydrationMarker";
import { isRunCancelledError } from "@/lib/utils/retry";

export type SettingsCatalogCategory =
  | "appleUpdates"
  | "securityBaselines"
  | "endpointPrivilegeManagement"
  | "maintenanceWindows";

export interface SettingsCatalogTemplateByCategory {
  appleUpdates: AppleUpdateTemplate;
  securityBaselines: SecurityBaselineTemplate;
  endpointPrivilegeManagement: EndpointPrivilegeManagementTemplate;
  maintenanceWindows: MaintenanceWindowTemplate;
}

export type SettingsCatalogCategoryTemplate =
  SettingsCatalogTemplateByCategory[SettingsCatalogCategory];

export interface SettingsCatalogCategoryDescriptor<
  C extends SettingsCatalogCategory = SettingsCatalogCategory,
> {
  readonly category: C;
  readonly logTag: string;
  readonly filePathField: keyof SettingsCatalogTemplateByCategory[C] & string;
  readonly checkCategoryLicense?: (context: ExecutionContext) => string | undefined;
  readonly checkTemplateLicense?: (
    template: SettingsCatalogTemplateByCategory[C],
    context: ExecutionContext
  ) => string | undefined;
}

export const SETTINGS_CATALOG_CATEGORY_DESCRIPTORS: {
  readonly [C in SettingsCatalogCategory]: SettingsCatalogCategoryDescriptor<C>;
} = {
  appleUpdates: {
    category: "appleUpdates",
    logTag: "[Apple Update Task]",
    filePathField: "_appleUpdateFilePath",
  },
  securityBaselines: {
    category: "securityBaselines",
    logTag: "[Security Baseline Task]",
    filePathField: "_securityBaselineFilePath",
    // The engine skips unlicensed creates before dispatch; this keeps the executor safe on its own.
    checkTemplateLicense: (template, context) =>
      context.hasDefenderForEndpointLicense === false && isDefenderForEndpointBaseline(template)
        ? LICENSE_SKIP_REASONS.defenderForEndpoint
        : undefined,
  },
  endpointPrivilegeManagement: {
    category: "endpointPrivilegeManagement",
    logTag: "[EPM Task]",
    filePathField: "_endpointPrivilegeManagementFilePath",
    // Checked before template lookup so an unlicensed tenant skips immediately even without cache.
    checkCategoryLicense: (context) =>
      context.hasEndpointPrivilegeManagementLicense === false
        ? LICENSE_SKIP_REASONS.endpointPrivilegeManagement
        : undefined,
  },
  maintenanceWindows: {
    category: "maintenanceWindows",
    logTag: "[Maintenance Window Task]",
    filePathField: "_maintenanceWindowFilePath",
  },
};

export function isSettingsCatalogCategory(
  category: TaskCategory
): category is SettingsCatalogCategory {
  return category in SETTINGS_CATALOG_CATEGORY_DESCRIPTORS;
}

/**
 * Find the Settings Catalog template for a task in the given category, by file path or by name.
 */
export function findSettingsCatalogCategoryTemplate<C extends SettingsCatalogCategory>(
  category: C,
  task: HydrationTask
): SettingsCatalogTemplateByCategory[C] | undefined {
  const descriptor = SETTINGS_CATALOG_CATEGORY_DESCRIPTORS[category];
  const templates = getCachedTemplates(category) as
    | SettingsCatalogTemplateByCategory[C][]
    | null;
  if (!Array.isArray(templates)) return undefined;
  return templates.find(
    (template) =>
      (task.templatePath !== undefined &&
        template[descriptor.filePathField] === task.templatePath) ||
      namesMatch(template.name, task.itemName)
  );
}

async function createSettingsCatalogCategoryPolicy(
  task: HydrationTask,
  template: SettingsCatalogCategoryTemplate,
  logTag: string,
  context: ExecutionContext
): Promise<ExecutionResult> {
  const policyName = template.name;
  try {
    const policies = requireTenantCache(context, "cachedSettingsCatalogPolicies");
    if (findExistingByName(policies, policyName, (policy) => policy.name)) {
      console.log(`${logTag} Settings Catalog policy already exists, skipping: "${policyName}"`);
      return { task, success: true, skipped: true, skipKind: "noOp", error: "Already exists" };
    }

    const unfilledPlaceholders = findTemplatePlaceholders(template);
    if (unfilledPlaceholders.length > 0) {
      const reason = formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders);
      console.warn(`${logTag} Skipping "${policyName}" - ${reason}`);
      return { task, success: false, skipped: true, skipKind: "blocked", error: reason };
    }

    if (context.isPreview) {
      return { task, success: true, skipped: false };
    }

    const created = await createSettingsCatalogPolicy(
      context.client,
      template as Record<string, unknown>
    );
    policies.push({ id: created.id, name: policyName, description: "" });
    return {
      task,
      success: true,
      skipped: false,
      createdId: created.id,
      ...(created.warning !== undefined ? { warning: created.warning } : {}),
    };
  } catch (error) {
    if (isRunCancelledError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`${logTag} Failed to create policy: "${policyName}"`, error);
    return { task, success: false, skipped: false, error: errorMessage, ...getGraphErrorInfo(error) };
  }
}

/**
 * Execute a Settings Catalog category task (create or delete) using its declarative descriptor.
 */
export async function executeSettingsCatalogCategoryTask(
  task: HydrationTask,
  context: ExecutionContext
): Promise<ExecutionResult> {
  // Delete uses the shared resolver and is never license-gated, so existing kit objects
  // can be removed after a license change (matches Import-IntuneBaseline).
  if (context.operationMode === "delete") {
    return executeDeleteTask(task, context);
  }

  if (context.operationMode !== "create") {
    return { task, success: false, skipped: false, error: "Invalid operation mode" };
  }

  if (!isSettingsCatalogCategory(task.category)) {
    return {
      task,
      success: false,
      skipped: false,
      error: `Unsupported Settings Catalog category: ${task.category}`,
    };
  }

  const descriptor = SETTINGS_CATALOG_CATEGORY_DESCRIPTORS[task.category];
  const categoryLicenseError = descriptor.checkCategoryLicense?.(context);
  if (categoryLicenseError) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: categoryLicenseError };
  }

  const template = findSettingsCatalogCategoryTemplate(task.category, task);
  if (!template) {
    console.error(`${descriptor.logTag} Template not found for: "${task.itemName}"`);
    return { task, success: false, skipped: false, error: "Template not found" };
  }

  const templateLicenseError = (
    descriptor.checkTemplateLicense as
      | ((t: SettingsCatalogCategoryTemplate, c: ExecutionContext) => string | undefined)
      | undefined
  )?.(template, context);
  if (templateLicenseError) {
    return { task, success: false, skipped: true, skipKind: "blocked", error: templateLicenseError };
  }

  return createSettingsCatalogCategoryPolicy(task, template, descriptor.logTag, context);
}
