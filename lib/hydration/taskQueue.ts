/* oxlint-disable react-doctor/async-await-in-loop -- task queue assembly preserves category ordering and cache side effects. */
/**
 * Task Queue Builder
 * Functions for building the hydration task queue from selected categories
 */

import {
  HydrationTask,
  OperationMode,
  TaskCategory,
  CategorySelections,
} from "@/types/hydration";
import type { BuildTaskQueueOptions } from "@/lib/hydration/types";
import { getTaskCategoryLabel } from "@/lib/hydration/categoryLabels";
import * as Templates from "@/templates";
import {
  fetchDynamicGroups,
  fetchStaticGroups,
  fetchFilters,
  fetchCompliancePolicies,
  fetchConditionalAccessPolicies,
  fetchAppProtectionPolicies,
  fetchEnrollmentProfiles,
  fetchNotificationTemplates,
  fetchCISBaselinePolicies,
  fetchCISBaselinePoliciesByCategories,
  fetchAppleUpdatePolicies,
  fetchRemediationTemplates,
  fetchSecurityBaselinePolicies,
  fetchEndpointPrivilegeManagementPolicies,
  fetchMaintenanceWindowPolicies,
  fetchWindowsUpdatePolicies,
  fetchCloudPkiTemplates,
  fetchBaselinePolicies,
  getCachedTemplates,
  cacheTemplates,
  type CloudPkiTemplate,
  type TemplateLoadReport,
} from "@/lib/templates/loader";
import { getCloudPkiKindOrder, sortCloudPkiTemplates } from "@/lib/templates/cloudPkiTypes";
import { getComplianceScriptDisplayName } from "@/lib/graph/compliance";
import { isStrictPrefix, namesMatch } from "@/lib/utils/hydrationMarker";

interface TemplateItem {
  displayName?: string;
  name?: string;
  optIn?: boolean;
  _oibFilePath?: string;
  _cisFilePath?: string;
  _cloudPkiFilePath?: string;
  _cloudPkiKind?: CloudPkiTemplate["_cloudPkiKind"];
  _cloudPkiFolder?: string;
  deviceCompliancePolicyScriptDefinition?: { displayName?: string };
}

function isCloudPkiTemplate(item: TemplateItem): item is CloudPkiTemplate {
  return (
    typeof item._cloudPkiFilePath === "string" &&
    typeof item._cloudPkiFolder === "string" &&
    typeof item._cloudPkiKind === "string"
  );
}

type QueueOptions = Omit<BuildTaskQueueOptions, "selectedCategories" | "operationMode">;
type TemplateLoad = (throwIfCancelled: () => void, report: TemplateLoadReport) => Promise<TemplateItem[]>;

/**
 * Copy the Autopilot Branding customization of the wizard to its create task. The executor
 * validates it again and builds the package from it. A delete does not use it.
 */
function attachAutopilotBrandingCustomization(
  tasks: HydrationTask[],
  operationMode: OperationMode,
  options?: QueueOptions,
): HydrationTask[] {
  const customization = options?.categorySelections?.win32Apps?.autopilotBranding;
  if (operationMode !== "create" || !customization) return tasks;
  return tasks.map((task) =>
    task.category === "win32Apps" &&
    Templates.getWin32AppTemplateByName(task.itemName)?.id === Templates.AUTOPILOT_BRANDING_WIN32_APP.id
      ? { ...task, autopilotBranding: customization }
      : task,
  );
}

/**
 * Copy the pinned WinGet version of each Win32 app to its create task. The executor checks the
 * version against the catalog and builds the package for it. A delete does not use it.
 */
function attachWinGetVersions(
  tasks: HydrationTask[],
  operationMode: OperationMode,
  options?: QueueOptions,
): HydrationTask[] {
  const versions = options?.categorySelections?.win32Apps?.wingetVersions;
  if (operationMode !== "create" || !versions) return tasks;
  return tasks.map((task) => {
    if (task.category !== "win32Apps") return task;
    const template = Templates.getWin32AppTemplateByName(task.itemName);
    const version = template ? versions[template.id] : undefined;
    return version === undefined ? task : { ...task, wingetVersion: version };
  });
}

/**
 * The templates that a category queues when it has no selection. A create does not queue an
 * opt-in Win32 app (a WinGet catalog app) unless the user selected it. A delete queues every
 * template, so it can remove an opt-in app that an earlier run created.
 */
function getUnselectedDefaultTemplates(
  category: TaskCategory,
  operationMode: OperationMode,
  templates: TemplateItem[],
): TemplateItem[] {
  if (category !== "win32Apps" || operationMode !== "create") return templates;
  return templates.filter((template) => template.optIn !== true);
}

function getTaskDedupKey(task: HydrationTask): string {
  return task.templatePath || task.itemName;
}

/**
 * Get the selected template keys for a category.
 * Returns undefined when there is no selection object (all templates are queued).
 * Returns an empty set for an explicit empty selection (no templates are queued).
 */
function getSelectedKeys(category: TaskCategory, options?: QueueOptions): Set<string> | undefined {
  if (category === "baseline") {
    const baselineSelection = options?.categorySelections?.baseline ?? options?.baselineSelection;
    return baselineSelection ? new Set(baselineSelection.selectedPolicies) : undefined;
  }

  const selection = options?.categorySelections?.[category as keyof CategorySelections];
  return selection && "selectedItems" in selection ? new Set(selection.selectedItems) : undefined;
}

/**
 * Get the key that a selection uses to identify a template.
 */
function getTemplateSelectionKey(category: TaskCategory, template: TemplateItem): string {
  if (category === "baseline") return template._oibFilePath ?? "";
  if (category === "cisBaseline") return template._cisFilePath ?? "";
  return template.displayName ?? "";
}

async function fetchAllGroups(throwIfCancelled: () => void, report: TemplateLoadReport): Promise<TemplateItem[]> {
  const dynamicGroups = await fetchDynamicGroups(report);
  throwIfCancelled();
  const staticGroups = await fetchStaticGroups(report);
  return [...dynamicGroups, ...staticGroups];
}

async function fetchEnrollmentTemplates(_throwIfCancelled: () => void, report: TemplateLoadReport): Promise<TemplateItem[]> {
  const profiles = (await fetchEnrollmentProfiles(report)) as Array<{ displayName?: string; name?: string }>;
  return profiles.map((profile) => ({
    ...profile,
    displayName: profile.displayName || profile.name || "Unknown Profile",
  }));
}

/**
 * Get the cache key and loader for the complete template list of a category.
 * The cached content depends only on the cache key, never on an item selection.
 */
function getTemplateSource(
  category: TaskCategory,
  selectedKeys: Set<string> | undefined,
  options?: QueueOptions,
): { cacheKey: string; load: TemplateLoad } {
  const asItems =
    <T extends TemplateItem>(load: (report: TemplateLoadReport) => Promise<T[]> | T[]): TemplateLoad =>
    async (_throwIfCancelled, report) =>
      await load(report);

  switch (category) {
    case "groups":
      return { cacheKey: category, load: fetchAllGroups };
    case "filters":
      return { cacheKey: category, load: asItems(fetchFilters) };
    case "compliance":
      return { cacheKey: category, load: asItems(fetchCompliancePolicies) };
    case "conditionalAccess":
      return { cacheKey: category, load: asItems(fetchConditionalAccessPolicies) };
    case "appProtection":
      return { cacheKey: category, load: asItems(fetchAppProtectionPolicies) };
    case "win32Apps":
      return { cacheKey: category, load: asItems(() => [...Templates.getWin32AppTemplates()]) };
    case "enrollment":
      return { cacheKey: category, load: fetchEnrollmentTemplates };
    case "notification":
      return { cacheKey: category, load: asItems(fetchNotificationTemplates) };
    case "baseline":
      return { cacheKey: category, load: asItems(fetchBaselinePolicies) };
    case "appleUpdates":
      return { cacheKey: category, load: asItems(fetchAppleUpdatePolicies) };
    case "remediations":
      return { cacheKey: category, load: asItems(fetchRemediationTemplates) };
    case "securityBaselines":
      return { cacheKey: category, load: asItems(fetchSecurityBaselinePolicies) };
    case "endpointPrivilegeManagement":
      return { cacheKey: category, load: asItems(fetchEndpointPrivilegeManagementPolicies) };
    case "maintenanceWindows":
      return { cacheKey: category, load: asItems(fetchMaintenanceWindowPolicies) };
    case "windowsUpdates":
      return { cacheKey: category, load: asItems(fetchWindowsUpdatePolicies) };
    case "cloudPki":
      return { cacheKey: category, load: asItems(fetchCloudPkiTemplates) };
    case "cisBaseline": {
      // A policy path selection needs every CIS policy. Without one, load only the selected sub-categories.
      const cisCategories = options?.selectedCISCategories?.length ? options.selectedCISCategories : undefined;
      if (selectedKeys || !cisCategories) {
        return { cacheKey: category, load: asItems(fetchCISBaselinePolicies) };
      }
      return {
        cacheKey: `${category}-${cisCategories.toSorted().join(",")}`,
        load: asItems((report) => fetchCISBaselinePoliciesByCategories(cisCategories, report)),
      };
    }
    default:
      return { cacheKey: category, load: async () => [] };
  }
}

function formatList(values: string[], limit = 5): string {
  const shown = values.slice(0, limit).join(", ");
  return values.length > limit ? `${shown} and ${values.length - limit} more` : shown;
}

/**
 * Check an incomplete template load. Throws when a template this run needs is missing,
 * so it is reported instead of silently dropped from the queue.
 */
function assertIncompleteLoadCoversSelection(
  category: TaskCategory,
  label: string,
  templates: TemplateItem[],
  selectedKeys: Set<string> | undefined,
  failedFiles: string[],
): void {
  const loadedKeys = new Set(templates.map((template) => getTemplateSelectionKey(category, template)));
  const missingKeys = selectedKeys ? [...selectedKeys].filter((key) => !loadedKeys.has(key)) : [];
  if (selectedKeys && missingKeys.length === 0) return;

  const missingDetail = selectedKeys ? ` Selected templates not loaded: ${formatList(missingKeys)}.` : "";
  throw new Error(
    `Could not load ${failedFiles.length} ${label} template file(s): ${formatList(failedFiles)}.${missingDetail} ` +
      "Check your connection and start the run again.",
  );
}

type ProgressEmitter = QueueOptions["onProgress"];

async function loadCategoryTemplatesForQueue(
  category: TaskCategory,
  label: string,
  operationMode: OperationMode,
  selection: CategorySelections[keyof CategorySelections] | undefined,
  selectedKeys: Set<string> | undefined,
  options: QueueOptions | undefined,
  throwIfCancelled: () => void,
  emit: ProgressEmitter,
): Promise<{ categoryTemplates: TemplateItem[]; items: TemplateItem[] }> {
  if (selectedKeys?.size === 0) {
    emit?.(`No ${label.toLowerCase()} items are selected`, "info");
    return { categoryTemplates: [], items: [] };
  }

  const source = getTemplateSource(category, selectedKeys, options);
  // An incomplete list from an earlier failed load is never reused; it is reloaded instead.
  const cached = getCachedTemplates(source.cacheKey, { completeOnly: true }) as TemplateItem[] | null;
  let templates: TemplateItem[];

  if (cached) {
    emit?.(`Using ${cached.length} cached templates for ${label}`, "info");
    templates = cached;
  } else {
    emit?.(`Fetching templates for ${label}...`);
    const report: TemplateLoadReport = { failedFiles: [] };
    throwIfCancelled();
    templates = await source.load(throwIfCancelled, report);
    throwIfCancelled();
    const complete = report.failedFiles.length === 0;
    if (!complete) {
      // A delete with a direct selection queues the selected tenant object names as they
      // are, so it does not need the templates. CIS is the exception: its selection is a
      // list of file paths that the templates map to display names.
      const queuesSelectionDirectly =
        operationMode === "delete" &&
        category !== "cisBaseline" &&
        !!selection &&
        "selectedItems" in selection &&
        !!selection.selectedItems?.length;
      if (queuesSelectionDirectly) {
        emit?.(
          `${report.failedFiles.length} ${label.toLowerCase()} template file(s) failed to load; the selected items are queued by name`,
          "warning",
        );
      } else {
        assertIncompleteLoadCoversSelection(category, label, templates, selectedKeys, report.failedFiles);
        emit?.(
          `${report.failedFiles.length} ${label.toLowerCase()} template file(s) failed to load; every selected template loaded`,
          "warning",
        );
      }
    }
    // Only the unfiltered template list is cached; the selection is applied per run. An incomplete
    // list stays readable for this run's executors but is reloaded by the next run.
    cacheTemplates(source.cacheKey, templates, { complete });
  }

  const items = selectedKeys
    ? templates.filter((template) => selectedKeys.has(getTemplateSelectionKey(category, template)))
    : getUnselectedDefaultTemplates(category, operationMode, templates);
  if (selectedKeys) {
    emit?.(`Filtered to ${items.length} of ${templates.length} ${label.toLowerCase()} based on selection`, "info");
  }
  return { categoryTemplates: templates, items };
}

function appendDirectCisDeleteTasks(
  tasks: HydrationTask[],
  nextId: () => string,
  operationMode: OperationMode,
  directSelectedItems: readonly string[],
  items: TemplateItem[],
): void {
  const pathToDisplayName = new Map<string, string>();
  for (const item of items) {
    const displayName = item.displayName || item.name;
    if (item._cisFilePath && displayName) {
      pathToDisplayName.set(item._cisFilePath, displayName);
    }
  }

  for (const selectedPath of directSelectedItems) {
    const displayName =
      pathToDisplayName.get(selectedPath) ||
      selectedPath.replace(/\.json$/, "").split("/").pop() ||
      selectedPath;
    tasks.push({
      id: nextId(),
      category: "cisBaseline",
      operation: operationMode,
      itemName: displayName,
      templatePath: selectedPath,
      status: "pending",
    });
  }
}

function appendDirectCloudPkiDeleteTasks(
  tasks: HydrationTask[],
  nextId: () => string,
  operationMode: OperationMode,
  directSelectedItems: readonly string[],
  categoryTemplates: TemplateItem[],
): void {
  // Delete Cloud PKI objects in reverse dependency order: SCEP -> trusted -> issuing CA -> root CA.
  const cloudPkiTemplates = categoryTemplates.filter(isCloudPkiTemplate);
  const resolved = directSelectedItems.map((itemName) => {
    const match = cloudPkiTemplates.find((template) => namesMatch(template.displayName, itemName));
    return {
      itemName,
      templatePath: match?._cloudPkiFilePath,
      rank: match ? getCloudPkiKindOrder(match._cloudPkiKind, "delete") : -1,
      folder: match?._cloudPkiFolder ?? "",
    };
  });
  resolved.sort((left, right) => {
    if (left.rank !== right.rank) return left.rank - right.rank;
    const folderDiff = left.folder.localeCompare(right.folder, "en");
    return folderDiff !== 0 ? folderDiff : left.itemName.localeCompare(right.itemName, "en");
  });
  for (const entry of resolved) {
    tasks.push({
      id: nextId(),
      category: "cloudPki",
      operation: operationMode,
      itemName: entry.itemName,
      ...(entry.templatePath ? { templatePath: entry.templatePath } : {}),
      status: "pending",
    });
  }
}

function appendDirectDeleteTasks(
  tasks: HydrationTask[],
  nextId: () => string,
  category: TaskCategory,
  operationMode: OperationMode,
  directSelectedItems: readonly string[],
  items: TemplateItem[],
  categoryTemplates: TemplateItem[],
): void {
  console.log(
    `[Task Queue] Using ${directSelectedItems.length} selected items directly for ${category} (delete mode)`,
  );

  // For cisBaseline, selectedItems contains file paths - need to look up displayNames
  if (category === "cisBaseline" && items.length > 0) {
    appendDirectCisDeleteTasks(tasks, nextId, operationMode, directSelectedItems, items);
    return;
  }

  if (category === "cloudPki") {
    appendDirectCloudPkiDeleteTasks(tasks, nextId, operationMode, directSelectedItems, categoryTemplates);
    return;
  }

  for (const itemName of directSelectedItems) {
    tasks.push({ id: nextId(), category, operation: operationMode, itemName, status: "pending" });
  }
}

function getTemplatePathForTask(category: TaskCategory, item: TemplateItem): string | undefined {
  if (category === "cisBaseline") return typeof item._cisFilePath === "string" ? item._cisFilePath : undefined;
  if (category === "baseline") return typeof item._oibFilePath === "string" ? item._oibFilePath : undefined;
  if (category === "cloudPki") return typeof item._cloudPkiFilePath === "string" ? item._cloudPkiFilePath : undefined;
  return undefined;
}

function resolveTemplateItemName(item: TemplateItem): string {
  const filePath = typeof item._cisFilePath === "string" ? item._cisFilePath : undefined;
  const extractedName = filePath ? filePath.replace(/\.json$/, "").split("/").pop() : undefined;
  // Use name first (matches batchExecutor lookup order: p.name || p.displayName)
  return (
    (typeof item.name === "string" ? item.name : undefined) ||
    item.displayName ||
    extractedName ||
    "Unknown Policy"
  );
}

function appendTemplateItemsAsTasks(
  tasks: HydrationTask[],
  nextId: () => string,
  category: TaskCategory,
  operationMode: OperationMode,
  items: TemplateItem[],
  hasBaselineSelections: boolean,
): void {
  if (operationMode === "delete" && hasBaselineSelections) {
    console.log(`[Task Queue] Using ${items.length} baseline items for ${category} (${operationMode} mode)`);
    for (const item of items) {
      tasks.push({
        id: nextId(),
        category,
        operation: operationMode,
        itemName: item.name || item.displayName || "Unknown Policy",
        ...(item._oibFilePath !== undefined ? { templatePath: item._oibFilePath } : {}),
        status: "pending",
      });
    }
    return;
  }

  const orderedItems =
    category === "cloudPki"
      ? sortCloudPkiTemplates(items.filter(isCloudPkiTemplate), operationMode)
      : items;
  console.log(
    `[Task Queue] Creating ${orderedItems.length} tasks for ${category}:`,
    orderedItems
      .slice(0, 5)
      .map((item) => item.displayName || item.name || "Unknown")
      .concat(orderedItems.length > 5 ? ["..."] : []),
  );

  for (const item of orderedItems) {
    const templatePath = getTemplatePathForTask(category, item);
    tasks.push({
      id: nextId(),
      category,
      operation: operationMode,
      itemName: resolveTemplateItemName(item),
      ...(templatePath !== undefined ? { templatePath } : {}),
      status: "pending",
    });
  }
}

function appendStrictComplianceScriptDeletes(
  tasks: HydrationTask[],
  nextId: () => string,
  category: TaskCategory,
  operationMode: OperationMode,
  items: TemplateItem[],
): void {
  // A strict prefix delete also removes the compliance script of each Custom Compliance
  // template. Its task comes after the compliance policies, because they use the script.
  if (category !== "compliance" || operationMode !== "delete" || !isStrictPrefix()) return;
  for (const item of items) {
    const itemName = getComplianceScriptDisplayName(item);
    if (itemName) tasks.push({ id: nextId(), category, operation: operationMode, itemName, status: "pending" });
  }
}

async function queueTasksForCategory(
  tasks: HydrationTask[],
  nextId: () => string,
  category: TaskCategory,
  categoryIndex: number,
  totalCategories: number,
  operationMode: OperationMode,
  options: QueueOptions | undefined,
  throwIfCancelled: () => void,
  emit: ProgressEmitter,
): Promise<void> {
  throwIfCancelled();
  console.log(`[Task Queue] Processing category: ${category}`);
  const label = getTaskCategoryLabel(category);
  emit?.(`[${categoryIndex + 1}/${totalCategories}] Loading templates for ${label}...`);

  const selection = options?.categorySelections?.[category as keyof CategorySelections];
  const selectedKeys = getSelectedKeys(category, options);
  const { categoryTemplates, items } = await loadCategoryTemplatesForQueue(
    category,
    label,
    operationMode,
    selection,
    selectedKeys,
    options,
    throwIfCancelled,
    emit,
  );

  emit?.(`Queuing ${items.length} ${label.toLowerCase()} tasks`, "success");

  const directSelectedItems =
    selection && "selectedItems" in selection && selection.selectedItems?.length
      ? selection.selectedItems
      : undefined;
  const hasBaselineSelections = category === "baseline" && selectedKeys !== undefined;

  if (operationMode === "delete" && directSelectedItems) {
    appendDirectDeleteTasks(tasks, nextId, category, operationMode, directSelectedItems, items, categoryTemplates);
  } else {
    appendTemplateItemsAsTasks(tasks, nextId, category, operationMode, items, hasBaselineSelections);
  }

  appendStrictComplianceScriptDeletes(tasks, nextId, category, operationMode, items);
}

function logQueueInputs(selectedCategories: TaskCategory[], options: QueueOptions | undefined): void {
  console.log(`[Task Queue] Building task queue for categories:`, selectedCategories);
  if (options?.selectedCISCategories) {
    console.log(`[Task Queue] Selected CIS categories:`, options.selectedCISCategories);
  }
  if (options?.baselineSelection?.selectedPolicies) {
    console.log(`[Task Queue] Selected baseline policies:`, options.baselineSelection.selectedPolicies.length);
  }
  if (options?.categorySelections) {
    console.log(`[Task Queue] Category selections provided for:`, Object.keys(options.categorySelections));
  }
}

function deduplicateQueuedTasks(tasks: HydrationTask[], emit: ProgressEmitter): HydrationTask[] {
  const seenItems = new Map<string, Set<string>>();
  const deduplicatedTasks = tasks.filter((task) => {
    let categoryItems = seenItems.get(task.category);
    if (!categoryItems) {
      categoryItems = new Set();
      seenItems.set(task.category, categoryItems);
    }
    const lowerName = getTaskDedupKey(task).toLowerCase();
    if (categoryItems.has(lowerName)) {
      console.log(`[Task Queue] Removed duplicate: "${getTaskDedupKey(task)}" (${task.category})`);
      return false;
    }
    categoryItems.add(lowerName);
    return true;
  });

  const duplicateCount = tasks.length - deduplicatedTasks.length;
  if (duplicateCount > 0) {
    console.log(`[Task Queue] Removed ${duplicateCount} duplicate task(s)`);
    emit?.(`Removed ${duplicateCount} duplicate task(s)`, "info");
  }
  return deduplicatedTasks;
}

/**
 * Build task queue from selected categories (async version)
 * Fetches real templates from local IntuneTemplates directory
 */
export async function buildTaskQueueAsync(
  selectedCategories: TaskCategory[],
  operationMode: OperationMode,
  options?: QueueOptions,
): Promise<HydrationTask[]> {
  const emit = options?.onProgress;
  const throwIfCancelled = (): void => {
    if (options?.shouldCancel?.()) {
      throw new Error("Task queue construction cancelled.");
    }
  };
  logQueueInputs(selectedCategories, options);
  emit?.(
    `Preparing ${selectedCategories.length} categor${selectedCategories.length === 1 ? "y" : "ies"}: ${selectedCategories.join(", ")}`,
  );

  const tasks: HydrationTask[] = [];
  let taskId = 1;
  const nextId = () => `task-${taskId++}`;

  for (const [categoryIndex, category] of selectedCategories.entries()) {
    await queueTasksForCategory(
      tasks,
      nextId,
      category,
      categoryIndex,
      selectedCategories.length,
      operationMode,
      options,
      throwIfCancelled,
      emit,
    );
  }

  const deduplicatedTasks = deduplicateQueuedTasks(tasks, emit);
  emit?.(`Deduplication complete. ${deduplicatedTasks.length} tasks ready for execution`, "success");
  console.log(`[Task Queue] Task queue built successfully with ${deduplicatedTasks.length} total tasks`);
  return attachWinGetVersions(
    attachAutopilotBrandingCustomization(deduplicatedTasks, operationMode, options),
    operationMode,
    options,
  );
}

/**
 * Get estimated task count for selected categories
 * Takes into account individual item selections if provided
 */
export function getEstimatedTaskCount(
  selectedCategories: TaskCategory[],
  categorySelections?: CategorySelections,
): number {
  let count = 0;

  for (const category of selectedCategories) {
    count += getEstimatedCategoryCount(category, categorySelections);
  }

  return count;
}

/**
 * Get estimated count for a single category
 * Returns selection count if items are selected, otherwise returns metadata count
 */
export function getEstimatedCategoryCount(category: TaskCategory, categorySelections?: CategorySelections): number {
  // Check if we have individual item selections for this category
  if (categorySelections) {
    const selectionKey = category as keyof CategorySelections;
    const selection = categorySelections[selectionKey];

    if (selection) {
      // For baseline, use selectedPolicies
      if (selectionKey === "baseline" && "selectedPolicies" in selection) {
        return selection.selectedPolicies.length;
      }
      // For other categories, use selectedItems. An explicit empty selection means no items.
      if ("selectedItems" in selection) {
        return selection.selectedItems.length;
      }
    }
  }

  // Fall back to metadata count if there is no selection object
  const metadata = Templates.TEMPLATE_METADATA[category as keyof typeof Templates.TEMPLATE_METADATA];
  return metadata?.count || 0;
}
