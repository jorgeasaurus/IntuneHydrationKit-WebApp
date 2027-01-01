/* oxlint-disable react-doctor/async-await-in-loop -- batch execution loops preserve retry, pause, cancellation, and cooldown semantics. */
/**
 * Batch Executor for Hydration Tasks
 * Executes CREATE operations using Microsoft Graph $batch endpoint.
 *
 * Stage architecture:
 * 1. Task preparation (`prepareTaskForBatch` + `POLICY_TYPE_SPECS` + canonical group/filter builders)
 * 2. Chunk dispatch & response classification (`executeBatchChunk`, `processBatchResponses`)
 * 3. Outer & inner retry/verification scheduling (`handleOuterBatchFailure`, `scheduleBatchRetryAndVerification`)
 * 4. Unknown-outcome recovery (`resolveUnknownCreateOutcomes`)
 * 5. Adaptive throttling (`createAdaptiveThrottleState`, `updateAdaptiveThrottleState`)
 * 6. Cache updates (`updateCacheAfterCreate`)
 */

import {
  BatchRequest,
  BatchResponse,
  BatchResult,
  extractBatchError,
  isBatchResponseSuccess,
  isBatchResponseConflict,
  isBatchResponseOutcomeUnknown,
  isBatchResponseRetryable,
  getRetryAfterFromBatchResponse,
} from "@/lib/graph/batch";
import type { ApiVersion } from "@/lib/graph/batch";
import { FoundObject, canResendCreateIfAbsent, decideUnknownCreate } from "@/lib/graph/client";
import {
  MAX_RETRIES,
  getErrorRetryAfterMs,
  getRetryDelayMs,
  isOutcomeUnknownError,
  isRunCancelledError,
} from "@/lib/utils/retry";
import { getBatchConfig } from "@/lib/config/batchConfig";
import { HydrationTask, BatchProgress, TaskCategory } from "@/types/hydration";
import { ExecutionContext, ExecutionResult, CISPolicyType } from "./types";
import { detectCISPolicyType } from "./policyDetection";
import { findBaselineMatch, recordBaselineMatch } from "./baselineEvidence";
import {
  findTemplatePlaceholders,
  formatUnfilledPlaceholdersSkipReason,
  resolveOIBOrganizationId,
} from "./templatePlaceholders";
import {
  buildFilterCreateBody,
  buildGroupCreateBody,
  findExistingFilter,
  findExistingGroup,
} from "./existingObjects";
import { getExistingSkipReason } from "./updateResolver";
import {
  emitStatus,
  markPendingTasksCancelled,
  markPreparedTasksCancelled,
  sleepWithExecutionControl,
  waitWhilePaused,
  normalizeName,
  findByNamePrecedence,
  findBaselineTemplate,
  findCISBaselineTemplate,
  getLicenseSkipReason,
  getOIBPolicyType,
} from "./utils";
import { isStrictPrefix } from "@/lib/utils/hydrationMarker";
import {
  POLICY_TYPE_SPECS,
  getPolicyCacheEntries,
  getPolicyEntryName,
  getPolicyTypeSpecByEndpoint,
} from "./policyTypeSpecs";
import {
  getCachedTemplates,
  GroupTemplate,
  FilterTemplate,
  ConditionalAccessTemplate,
} from "@/lib/templates/loader";
import {
  CONDITIONAL_ACCESS_POLICIES_ENDPOINT,
  buildConditionalAccessCreatePlan,
  findHydrationConditionalAccessPolicy,
} from "@/lib/graph/conditionalAccess";
import {
  getConditionalAccessBlockReason,
  getPrivatePreviewFeatureName,
  getPrivatePreviewSkipReason,
  logConditionalAccessBatchRequestFailureDiagnostics,
  logConditionalAccessCreateFailureDiagnostics,
  shouldLogConditionalAccessCreateFailure,
} from "./conditionalAccessBatch";
import { DeviceGroup, DeviceFilter } from "@/types/graph";
import { markTaskSkipped } from "./taskTransitions";
import { getGraphErrorInfo, setTaskGraphError, type GraphErrorInfo } from "./graphError";
import { recordCreatedObject } from "./createdObject";
import { getTaskCategoryLabel } from "./categoryLabels";

const MIN_ADAPTIVE_BATCH_SIZE = 2;
const MAX_ADAPTIVE_DELAY_MS = 30_000;
const GROUPS_ENDPOINT = "/groups";
const FILTERS_ENDPOINT = "/deviceManagement/assignmentFilters";

interface PreparedBatchTask {
  task: HydrationTask;
  request: BatchRequest;
  apiVersion: ApiVersion;
  warning?: string;
}

type BatchPrepareResult =
  | { type: "batch"; data: PreparedBatchTask }
  | { type: "skip"; reason: string; skipKind: "noOp" | "blocked" }
  | { type: "sequential" };

type BuildBodyResult =
  | { type: "body"; body: Record<string, unknown>; apiVersion?: ApiVersion; endpoint?: string }
  | { type: "skip"; reason: string }
  | { type: "error"; reason: string };

interface BaselineRequestResult {
  body: Record<string, unknown>;
  endpoint: string;
  policyType: CISPolicyType;
  warning?: string;
}

interface BaselineSkipResult {
  skip: true;
  reason: string;
  skipKind?: "noOp" | "blocked";
}

type BaselineBuildResult = BaselineRequestResult | BaselineSkipResult | null;

/** A create request whose outcome is not known, with the error that it got. */
interface UnknownCreateOutcome {
  item: PreparedBatchTask;
  error: unknown;
}

interface AdaptiveThrottleState {
  currentBatchDelay: number;
  currentBatchSize: number;
  consecutiveUnthrottledBatches: number;
  readonly initialBatchSize: number;
  readonly defaultBatchDelay: number;
}

function buildGroupRequestBody(task: HydrationTask, context: ExecutionContext): BuildBodyResult {
  const cachedGroups = getCachedTemplates("groups");
  const template: GroupTemplate | DeviceGroup | undefined = Array.isArray(cachedGroups)
    ? (cachedGroups as GroupTemplate[]).find((group) => group.displayName === task.itemName)
    : undefined;

  if (!template) {
    console.log(`[BatchExecutor:groups] ✗ No template found for "${task.itemName}"`);
    return { type: "error", reason: "Template not found" };
  }
  if (!context.cachedIntuneGroups) return { type: "error", reason: "Group cache is not loaded" };

  if (findExistingGroup(context.cachedIntuneGroups, template.displayName)) {
    console.log(`[BatchExecutor:groups] ✗ Group already exists: "${task.itemName}"`);
    return { type: "skip", reason: "Group already exists" };
  }

  // The sequential executor sets the service principal owner in the create request (groupTask.ts).
  if ("requiresServicePrincipalOwner" in template && template.requiresServicePrincipalOwner) {
    return { type: "error", reason: "The group needs a service principal owner" };
  }

  console.log(`[BatchExecutor:groups] ✓ Will create group: "${task.itemName}"`);
  return { type: "body", body: { ...buildGroupCreateBody(template) } };
}

function buildFilterRequestBody(task: HydrationTask, context: ExecutionContext): BuildBodyResult {
  const cachedFilterTemplates = getCachedTemplates("filters");
  const template: FilterTemplate | DeviceFilter | undefined = Array.isArray(cachedFilterTemplates)
    ? (cachedFilterTemplates as FilterTemplate[]).find((filter) => filter.displayName === task.itemName)
    : undefined;

  if (!template) return { type: "error", reason: "Template not found" };
  if (!context.cachedFilters) return { type: "error", reason: "Filter cache is not loaded" };
  if (findExistingFilter(context.cachedFilters, template.displayName)) {
    return { type: "skip", reason: "Filter already exists" };
  }

  return { type: "body", body: { ...buildFilterCreateBody(template) } };
}

function buildConditionalAccessRequestBody(task: HydrationTask): BuildBodyResult {
  const cachedPolicies = getCachedTemplates("conditionalAccess");
  const template = Array.isArray(cachedPolicies)
    ? (cachedPolicies as ConditionalAccessTemplate[]).find((policy) => policy.displayName === task.itemName)
    : undefined;

  if (!template) return { type: "error", reason: "Template not found" };

  const plan = buildConditionalAccessCreatePlan({ ...template });
  return {
    type: "body",
    body: plan.payload,
    endpoint: plan.endpoint,
    apiVersion: plan.apiVersion,
  };
}

async function buildBaselineRequestBody(
  task: HydrationTask,
  context: ExecutionContext
): Promise<BaselineBuildResult> {
  const found = findBaselineTemplate(task, context);
  if (!found) {
    console.log(`[BatchExecutor:baseline] ✗ No template found for "${task.itemName}"`);
    return null;
  }

  const template = resolveOIBOrganizationId(found, context.tenantId);
  const policyName = (template.name || template.displayName) as string;
  const policyType =
    getOIBPolicyType(template) ?? detectCISPolicyType(template as Record<string, unknown>);
  console.log(
    `[BatchExecutor] OIB policy "${policyName}" type: ${template._oibPolicyType || "(none)"} -> ${policyType}`
  );

  if (policyType === "AppProtection" || !POLICY_TYPE_SPECS[policyType].batchableInOib) {
    console.log(`[BatchExecutor] Skipping "${policyName}" - unsupported type for batching: ${policyType}`);
    return null;
  }

  const exists = await policyExistsInCache(policyType, policyName, context, "[BatchExecutor]", {
    task,
    template,
  });
  if (exists === undefined) return null;
  if (exists) return { skip: true, reason: `${policyType} "${policyName}" already exists` };

  const unfilledPlaceholders = findTemplatePlaceholders(template);
  if (unfilledPlaceholders.length > 0) {
    return {
      skip: true,
      skipKind: "blocked",
      reason: formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders),
    };
  }

  const spec = POLICY_TYPE_SPECS[policyType];
  const built = spec.buildOibPayload(template as Record<string, unknown>);
  return {
    body: built.body,
    endpoint: spec.endpoint,
    policyType,
    ...(built.warning ? { warning: built.warning } : {}),
  };
}

async function buildCISBaselineRequestBody(
  task: HydrationTask,
  context: ExecutionContext,
  seenCisBatchKeys?: Set<string>
): Promise<BaselineBuildResult> {
  const rawTemplate = findCISBaselineTemplate(task);
  if (!rawTemplate) {
    console.log(`[BatchExecutor] No template found for CIS task: "${task.templatePath || task.itemName}"`);
    return null;
  }

  const template = resolveOIBOrganizationId(rawTemplate, context.tenantId);
  const policyName = (template.name || template.displayName) as string;
  const policyType = detectCISPolicyType(template as Record<string, unknown>);
  const spec = POLICY_TYPE_SPECS[policyType];
  if (!spec.batchableInCis) return null;

  const exists = await policyExistsInCache(policyType, policyName, context, "[BatchExecutor] CIS");
  if (exists === undefined) return null;
  if (exists) return { skip: true, reason: `${policyType} "${policyName}" already exists` };

  const unfilledPlaceholders = findTemplatePlaceholders(template);
  if (unfilledPlaceholders.length > 0) {
    return {
      skip: true,
      skipKind: "blocked",
      reason: formatUnfilledPlaceholdersSkipReason(unfilledPlaceholders),
    };
  }

  const built = spec.buildCisPayload(template as Record<string, unknown>);
  const dedupName = isStrictPrefix() ? policyName : normalizeName(policyName);
  const dedupKey = `${spec.endpoint}::${dedupName}`;
  if (seenCisBatchKeys?.has(dedupKey)) {
    return {
      skip: true,
      skipKind: "noOp",
      reason: `${policyType} "${policyName}" duplicate template already queued in this run`,
    };
  }
  seenCisBatchKeys?.add(dedupKey);

  return {
    body: built.body,
    endpoint: spec.endpoint,
    policyType,
    ...(built.warning ? { warning: built.warning } : {}),
  };
}

function toBatchRequestResult(
  task: HydrationTask,
  requestId: string,
  endpoint: string,
  body: Record<string, unknown>,
  apiVersion: ApiVersion,
  warning?: string
): BatchPrepareResult {
  return {
    type: "batch",
    data: {
      task,
      apiVersion,
      ...(warning ? { warning } : {}),
      request: {
        id: requestId,
        method: "POST",
        url: endpoint,
        body,
        headers: { "Content-Type": "application/json" },
      },
    },
  };
}

function prepareGroupOrFilterTask(
  task: HydrationTask,
  context: ExecutionContext,
  requestId: string,
  endpoint: string,
  apiVersion: ApiVersion,
  builder: (t: HydrationTask, c: ExecutionContext) => BuildBodyResult
): BatchPrepareResult {
  const result = builder(task, context);
  if (result.type === "skip" && context.updateExisting) return { type: "sequential" };
  if (result.type === "skip") return { type: "skip", reason: result.reason, skipKind: "noOp" };
  if (result.type === "error") return { type: "sequential" };
  return toBatchRequestResult(task, requestId, endpoint, result.body, apiVersion);
}

async function prepareConditionalAccessTask(
  task: HydrationTask,
  context: ExecutionContext,
  requestId: string
): Promise<BatchPrepareResult> {
  const exists = await policyExistsInCache("ConditionalAccess", task.itemName, context);
  if (exists === undefined) return { type: "sequential" };
  if (exists) return { type: "skip", reason: "Already exists", skipKind: "noOp" };

  const result = buildConditionalAccessRequestBody(task);
  if (result.type === "skip") return { type: "skip", reason: result.reason, skipKind: "blocked" };
  if (result.type === "error") return { type: "sequential" };
  return toBatchRequestResult(
    task,
    requestId,
    result.endpoint || CONDITIONAL_ACCESS_POLICIES_ENDPOINT,
    result.body,
    result.apiVersion || "v1.0"
  );
}

async function prepareBaselineFamilyTask(
  task: HydrationTask,
  requestId: string,
  buildResult: BaselineBuildResult
): Promise<BatchPrepareResult> {
  if (!buildResult) return { type: "sequential" };
  if ("skip" in buildResult) {
    return { type: "skip", reason: buildResult.reason, skipKind: buildResult.skipKind ?? "noOp" };
  }
  return toBatchRequestResult(
    task,
    requestId,
    buildResult.endpoint,
    buildResult.body,
    "beta",
    buildResult.warning
  );
}

async function prepareTaskForBatch(
  task: HydrationTask,
  context: ExecutionContext,
  requestId: string,
  seenCisBatchKeys?: Set<string>
): Promise<BatchPrepareResult> {
  const licenseSkipReason = getLicenseSkipReason(task, context);
  if (licenseSkipReason) {
    return { type: "skip", reason: licenseSkipReason, skipKind: "blocked" };
  }

  if (task.category === "groups") {
    return prepareGroupOrFilterTask(task, context, requestId, GROUPS_ENDPOINT, "v1.0", buildGroupRequestBody);
  }
  if (task.category === "filters") {
    return prepareGroupOrFilterTask(task, context, requestId, FILTERS_ENDPOINT, "beta", buildFilterRequestBody);
  }
  if (task.category === "conditionalAccess") {
    return prepareConditionalAccessTask(task, context, requestId);
  }
  if (task.category === "baseline") {
    return prepareBaselineFamilyTask(task, requestId, await buildBaselineRequestBody(task, context));
  }
  if (task.category === "cisBaseline") {
    return prepareBaselineFamilyTask(
      task,
      requestId,
      await buildCISBaselineRequestBody(task, context, seenCisBatchKeys)
    );
  }
  return { type: "sequential" };
}

interface PartitionedBatchTasks {
  batchableTasks: PreparedBatchTask[];
  nonBatchableTasks: HydrationTask[];
  skippedTasks: Array<{ task: HydrationTask; reason: string; skipKind: "noOp" | "blocked" }>;
  cancelled: boolean;
}

async function partitionTasksForBatch(
  tasks: HydrationTask[],
  context: ExecutionContext,
  results: ExecutionResult[]
): Promise<PartitionedBatchTasks> {
  const batchableTasks: PreparedBatchTask[] = [];
  const nonBatchableTasks: HydrationTask[] = [];
  const skippedTasks: Array<{ task: HydrationTask; reason: string; skipKind: "noOp" | "blocked" }> = [];
  const seenCisBatchKeys = new Set<string>();

  const categoryCounts = tasks.reduce<Record<string, number>>((acc, task) => {
    acc[task.category] = (acc[task.category] || 0) + 1;
    return acc;
  }, {});

  let currentCategory = "";
  let categoryProcessed = 0;
  let categoryTotal = 0;

  for (const [index, task] of tasks.entries()) {
    if ((await waitWhilePaused(context)) === "cancelled") {
      markPendingTasksCancelled(tasks, results, context);
      return { batchableTasks, nonBatchableTasks, skippedTasks, cancelled: true };
    }

    if (task.category !== currentCategory) {
      currentCategory = task.category;
      categoryTotal = categoryCounts[currentCategory] || 0;
      categoryProcessed = 0;
      emitStatus(context, `Preparing ${getTaskCategoryLabel(currentCategory)} (${categoryTotal} items)...`, "progress", "create");
    }

    categoryProcessed += 1;
    if (categoryTotal > 25 && categoryProcessed % 25 === 0) {
      emitStatus(
        context,
        `Preparing ${getTaskCategoryLabel(currentCategory)}: ${categoryProcessed}/${categoryTotal}...`,
        "progress",
        "create"
      );
    }

    const prepared = await prepareTaskForBatch(task, context, `req-${index}`, seenCisBatchKeys);
    if (prepared.type === "batch") batchableTasks.push(prepared.data);
    else if (prepared.type === "skip") {
      skippedTasks.push({ task, reason: prepared.reason, skipKind: prepared.skipKind });
    } else {
      nonBatchableTasks.push(task);
    }
  }

  return { batchableTasks, nonBatchableTasks, skippedTasks, cancelled: false };
}

function emitSkippedBatchTasks(
  skippedTasks: Array<{ task: HydrationTask; reason: string; skipKind: "noOp" | "blocked" }>,
  results: ExecutionResult[],
  context: ExecutionContext
): void {
  const skipTime = new Date();
  for (const { task, reason: skipReason, skipKind } of skippedTasks) {
    const reason = getExistingSkipReason(task, skipReason, context) ?? skipReason;
    markTaskSkipped(task, skipKind, reason);
    task.startTime = skipTime;
    task.endTime = skipTime;
    results.push({ task, success: false, skipped: true, skipKind, error: reason });
    context.onTaskComplete?.(task);
  }
}

/**
 * Execute tasks in batches
 * Groups tasks by API version and executes in chunks
 */
export async function executeTasksInBatches(
  tasks: HydrationTask[],
  context: ExecutionContext
): Promise<ExecutionResult[]> {
  const config = getBatchConfig();
  const results: ExecutionResult[] = [];
  emitStatus(context, `Preparing ${tasks.length} items for batch creation...`, "progress", "create");
  console.log(`[BatchExecutor] Preparing ${tasks.length} tasks for batch execution (batch size: ${config.defaultBatchSize})`);

  const partitioned = await partitionTasksForBatch(tasks, context, results);
  if (partitioned.cancelled) return results;

  const { batchableTasks, nonBatchableTasks, skippedTasks } = partitioned;
  emitSkippedBatchTasks(skippedTasks, results, context);

  const skipMsg = skippedTasks.length > 0 ? `, ${skippedTasks.length} duplicates skipped` : "";
  const seqMsg = nonBatchableTasks.length > 0 ? `, ${nonBatchableTasks.length} sequential` : "";
  emitStatus(
    context,
    `Preparation complete - sending ${batchableTasks.length} items${skipMsg}${seqMsg}`,
    "info",
    "create"
  );

  const v1Tasks = batchableTasks.filter((task) => task.apiVersion === "v1.0");
  const betaTasks = batchableTasks.filter((task) => task.apiVersion === "beta");

  if (v1Tasks.length > 0) {
    results.push(...(await executeBatchGroup(v1Tasks, context, "v1.0")));
  }
  if (betaTasks.length > 0) {
    results.push(...(await executeBatchGroup(betaTasks, context, "beta")));
  }

  for (const task of nonBatchableTasks) {
    results.push({ task, success: false, skipped: false, error: "NEEDS_SEQUENTIAL_EXECUTION" });
  }
  return results;
}

function createAdaptiveThrottleState(
  preparedTasks: PreparedBatchTask[],
  config: ReturnType<typeof getBatchConfig>
): AdaptiveThrottleState {
  const initialBatchSize = preparedTasks.reduce(
    (batchSize, preparedTask) =>
      Math.min(
        batchSize,
        config.categoryBatchSizes?.[preparedTask.task.category] ?? config.defaultBatchSize
      ),
    config.defaultBatchSize
  );
  if (initialBatchSize < config.defaultBatchSize) {
    console.log(`[BatchExecutor] Using reduced batch size ${initialBatchSize} for throttle-sensitive categories`);
  }
  return {
    currentBatchDelay: config.delayBetweenBatches,
    currentBatchSize: initialBatchSize,
    consecutiveUnthrottledBatches: 0,
    initialBatchSize,
    defaultBatchDelay: config.delayBetweenBatches,
  };
}

function updateAdaptiveThrottleState(
  state: AdaptiveThrottleState,
  batchThrottleCount: number,
  chunkLength: number,
  batchIndex: number,
  context: ExecutionContext
): void {
  if (batchThrottleCount > 0) {
    state.consecutiveUnthrottledBatches = 0;
    state.currentBatchDelay = Math.min(state.currentBatchDelay * 2, MAX_ADAPTIVE_DELAY_MS);
    console.log(
      `[BatchExecutor] Throttling detected in batch ${batchIndex + 1} - ${batchThrottleCount}/${chunkLength} items throttled, increasing delay to ${state.currentBatchDelay}ms`
    );
    emitStatus(context, `Throttling detected - slowing down (delay ${state.currentBatchDelay}ms)`, "warning");

    const throttleRatio = batchThrottleCount / chunkLength;
    if (throttleRatio > 0.5 && state.currentBatchSize > MIN_ADAPTIVE_BATCH_SIZE) {
      state.currentBatchSize = Math.max(Math.floor(state.currentBatchSize / 2), MIN_ADAPTIVE_BATCH_SIZE);
      emitStatus(context, `Heavy throttling - reducing batch size to ${state.currentBatchSize}`, "warning");
    }
    return;
  }

  state.consecutiveUnthrottledBatches += 1;
  if (state.consecutiveUnthrottledBatches < 2) return;

  if (state.currentBatchDelay > state.defaultBatchDelay) {
    state.currentBatchDelay = Math.max(Math.floor(state.currentBatchDelay / 2), state.defaultBatchDelay);
  }
  if (state.currentBatchSize < state.initialBatchSize) {
    state.currentBatchSize = Math.min(
      state.currentBatchSize + Math.floor(state.initialBatchSize / 4),
      state.initialBatchSize
    );
  }
}

function completePreviewItems(
  items: PreparedBatchTask[],
  results: ExecutionResult[],
  context: ExecutionContext
): void {
  for (const { task } of items) {
    task.status = "success";
    task.endTime = new Date();
    results.push({ task, success: true, skipped: false });
    context.onTaskComplete?.(task);
  }
}

function getBatchRefusalSkipReason(
  task: HydrationTask,
  response: BatchResponse,
  error: ReturnType<typeof extractBatchError>
): string | null {
  // Only a 400 response is a tenant refusal, as in the module (Get-TenantRefusalSkipReason).
  if (response.status !== 400) return null;
  const privatePreviewFeatureName = getPrivatePreviewFeatureName(error);
  if (privatePreviewFeatureName) return getPrivatePreviewSkipReason(privatePreviewFeatureName);
  if (task.category === "conditionalAccess") return getConditionalAccessBlockReason(error);
  return null;
}

interface ProcessedBatchResponses {
  pendingRetry: PreparedBatchTask[];
  unknownOutcomes: UnknownCreateOutcome[];
  retryAfterMs?: number;
  throttledCount: number;
}

function handleTerminalBatchResponse(
  item: PreparedBatchTask,
  response: BatchResponse,
  version: ApiVersion,
  results: ExecutionResult[],
  context: ExecutionContext
): boolean {
  const { task } = item;
  const error = extractBatchError(response);
  if (shouldLogConditionalAccessCreateFailure(item, response, error)) {
    logConditionalAccessCreateFailureDiagnostics(item, response, error, version);
  }

  const skipReason = getBatchRefusalSkipReason(task, response, error);
  const errorInfo = getGraphErrorInfo(error);
  if (skipReason) {
    markTaskSkipped(task, "blocked", skipReason);
    setTaskGraphError(task, errorInfo);
    task.endTime = new Date();
    results.push({ task, success: false, skipped: true, skipKind: "blocked", error: skipReason, ...errorInfo });
    context.onTaskComplete?.(task);
    return false;
  }

  failPreparedTask(item, error.message, results, context, errorInfo);
  return response.status === 429 || isThrottleErrorMessage(error.message);
}

function recordBatchResponseSuccess(
  item: PreparedBatchTask,
  response: BatchResponse,
  results: ExecutionResult[],
  context: ExecutionContext
): void {
  const { task } = item;
  const createdId = (response.body as Record<string, unknown>)?.id as string | undefined;
  task.status = "success";
  if (item.warning) task.warning = item.warning;
  task.endTime = new Date();
  recordCreatedObject(task, createdId, context);
  results.push({
    task,
    success: true,
    skipped: false,
    ...(createdId !== undefined ? { createdId } : {}),
    ...(item.warning ? { warning: item.warning } : {}),
  });
  context.onTaskComplete?.(task);
  updateCacheAfterCreate(item, response, context);
}

function recordBatchResponseUnknown(
  item: PreparedBatchTask,
  response: BatchResponse,
  version: ApiVersion,
  state: ProcessedBatchResponses
): void {
  const error = extractBatchError(response);
  if (shouldLogConditionalAccessCreateFailure(item, response, error)) {
    logConditionalAccessCreateFailureDiagnostics(item, response, error, version);
  }
  const graphError = Object.assign(new Error(error.message), { status: error.status, code: error.code });
  state.unknownOutcomes.push({ item, error: graphError });
}

function processSingleBatchResponse(params: {
  item: PreparedBatchTask;
  response: BatchResponse | undefined;
  retryCount: number;
  version: ApiVersion;
  results: ExecutionResult[];
  context: ExecutionContext;
  state: ProcessedBatchResponses;
}): void {
  const { item, response, retryCount, version, results, context, state } = params;
  const { task } = item;

  if (!response) {
    state.unknownOutcomes.push({ item, error: new Error("No response received") });
    return;
  }

  if (isBatchResponseSuccess(response.status)) {
    recordBatchResponseSuccess(item, response, results, context);
    return;
  }

  if (isBatchResponseConflict(response.status)) {
    markTaskSkipped(task, "noOp", "Already exists");
    task.endTime = new Date();
    results.push({ task, success: false, skipped: true, skipKind: "noOp", error: "Already exists" });
    context.onTaskComplete?.(task);
    return;
  }

  if (isBatchResponseRetryable(response) && retryCount < MAX_RETRIES) {
    const headerDelay = getRetryAfterFromBatchResponse(response.headers);
    if (headerDelay !== undefined) {
      state.retryAfterMs = Math.max(state.retryAfterMs ?? 0, headerDelay);
    }
    state.pendingRetry.push(item);
    if (response.status === 429) state.throttledCount += 1;
    console.log(`[BatchExecutor] Response ${response.status} for "${task.itemName}" -- queued for retry`);
    return;
  }

  if (isBatchResponseOutcomeUnknown(response)) {
    recordBatchResponseUnknown(item, response, version, state);
    return;
  }

  if (handleTerminalBatchResponse(item, response, version, results, context)) {
    state.throttledCount += 1;
  }
}

function processBatchResponses(
  currentItems: PreparedBatchTask[],
  batchResult: BatchResult,
  retryCount: number,
  version: ApiVersion,
  results: ExecutionResult[],
  context: ExecutionContext
): ProcessedBatchResponses {
  const responseMap = new Map(batchResult.responses.map((response) => [response.id, response]));
  const state: ProcessedBatchResponses = {
    pendingRetry: [],
    unknownOutcomes: [],
    throttledCount: 0,
  };

  for (const item of currentItems) {
    processSingleBatchResponse({
      item,
      response: responseMap.get(item.request.id),
      retryCount,
      version,
      results,
      context,
      state,
    });
  }
  return state;
}

async function handleOuterBatchError(params: {
  error: unknown;
  currentItems: PreparedBatchTask[];
  remainingTasks: PreparedBatchTask[];
  batchIndex: number;
  outerRetryCount: number;
  version: ApiVersion;
  results: ExecutionResult[];
  context: ExecutionContext;
}): Promise<{ action: "retry" | "done" | "cancelled"; outerRetryCount: number; throttledDelta: number }> {
  const { error, currentItems, remainingTasks, batchIndex, outerRetryCount, version, results, context } = params;

  if (isRunCancelledError(error)) {
    markPreparedTasksCancelled([...currentItems, ...remainingTasks], results, context);
    return { action: "cancelled", outerRetryCount, throttledDelta: 0 };
  }

  const errorMessage = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: unknown }).status;
  const notProcessed = status === 429 || status === 503;

  if (notProcessed && outerRetryCount < MAX_RETRIES) {
    const delay = getRetryDelayMs(outerRetryCount, getErrorRetryAfterMs(error));
    const nextRetry = outerRetryCount + 1;
    console.warn(`[BatchExecutor] Batch ${batchIndex + 1} request got ${status}; retry ${nextRetry}/${MAX_RETRIES} in ${delay}ms`);
    emitStatus(
      context,
      `Graph throttled the batch request (HTTP ${status}). Sending ${currentItems.length} items again in ${Math.ceil(delay / 1000)}s (attempt ${nextRetry}/${MAX_RETRIES})...`,
      "warning"
    );
    if ((await sleepWithExecutionControl(delay, context)) === "cancelled") {
      markPreparedTasksCancelled([...currentItems, ...remainingTasks], results, context);
      return { action: "cancelled", outerRetryCount: nextRetry, throttledDelta: currentItems.length };
    }
    return { action: "retry", outerRetryCount: nextRetry, throttledDelta: currentItems.length };
  }

  console.error(`[BatchExecutor] Batch ${batchIndex + 1} request failed:`, errorMessage);
  logConditionalAccessBatchRequestFailureDiagnostics(currentItems, errorMessage, version);

  if (!notProcessed && isOutcomeUnknownError(error)) {
    const outcome = await resolveUnknownCreateOutcomes(
      currentItems.map((item) => ({ item, error })),
      context,
      version,
      results,
      MAX_RETRIES
    );
    if (outcome.status === "cancelled") {
      markPreparedTasksCancelled(remainingTasks, results, context);
      return { action: "cancelled", outerRetryCount, throttledDelta: 0 };
    }
    return { action: "done", outerRetryCount, throttledDelta: 0 };
  }

  const message = notProcessed
    ? `${errorMessage} (Graph did not accept the batch request after ${MAX_RETRIES} retries. The items were not created.)`
    : errorMessage;
  const errorInfo = getGraphErrorInfo(error);
  for (const item of currentItems) {
    failPreparedTask(item, message, results, context, errorInfo);
  }
  return {
    action: "done",
    outerRetryCount,
    throttledDelta: notProcessed ? currentItems.length : 0,
  };
}

async function resolveDeferred503Creates(params: {
  deferred503s: UnknownCreateOutcome[];
  pendingRetry: PreparedBatchTask[];
  remainingTasks: PreparedBatchTask[];
  retryCount: number;
  version: ApiVersion;
  results: ExecutionResult[];
  context: ExecutionContext;
}): Promise<boolean> {
  const { deferred503s, pendingRetry, remainingTasks, retryCount, version, results, context } = params;
  if (deferred503s.length === 0) return false;
  const outcome = await resolveUnknownCreateOutcomes(deferred503s, context, version, results, retryCount);
  if (outcome.status === "cancelled") {
    markPreparedTasksCancelled([...pendingRetry, ...remainingTasks], results, context);
    return true;
  }
  pendingRetry.push(...outcome.resend);
  if (pendingRetry.length > 0 && (await waitWhilePaused(context)) === "cancelled") {
    markPreparedTasksCancelled([...pendingRetry, ...remainingTasks], results, context);
    return true;
  }
  return false;
}

async function scheduleBatchRetryAndVerification(params: {
  processed: ProcessedBatchResponses;
  remainingTasks: PreparedBatchTask[];
  retryCount: number;
  version: ApiVersion;
  results: ExecutionResult[];
  context: ExecutionContext;
}): Promise<{ nextItems: PreparedBatchTask[]; retryCount: number; cancelled: boolean }> {
  const { processed, remainingTasks, retryCount, version, results, context } = params;
  const deferred503s: UnknownCreateOutcome[] = [];
  const terminalUnknowns: UnknownCreateOutcome[] = [];

  for (const entry of processed.unknownOutcomes) {
    if (canResendCreateIfAbsent(entry.error, entry.item.request.body, retryCount)) {
      deferred503s.push(entry);
    } else {
      terminalUnknowns.push(entry);
    }
  }

  if (terminalUnknowns.length > 0) {
    const outcome = await resolveUnknownCreateOutcomes(terminalUnknowns, context, version, results, retryCount);
    if (outcome.status === "cancelled") {
      markPreparedTasksCancelled(
        [...processed.pendingRetry, ...deferred503s.map(({ item }) => item), ...remainingTasks],
        results,
        context
      );
      return { nextItems: [], retryCount, cancelled: true };
    }
  }

  if (processed.pendingRetry.length === 0 && deferred503s.length === 0) {
    return { nextItems: [], retryCount, cancelled: false };
  }

  const delay = getRetryDelayMs(retryCount, processed.retryAfterMs);
  const nextRetryCount = retryCount + 1;
  emitStatus(
    context,
    processed.pendingRetry.length > 0
      ? `Retrying ${processed.pendingRetry.length} throttled requests (attempt ${nextRetryCount}/${MAX_RETRIES})...`
      : `Waiting before checking ${deferred503s.length} failed create request(s) (attempt ${nextRetryCount}/${MAX_RETRIES})...`,
    "warning"
  );

  if ((await sleepWithExecutionControl(delay, context)) === "cancelled") {
    markPreparedTasksCancelled(
      [...processed.pendingRetry, ...deferred503s.map(({ item }) => item), ...remainingTasks],
      results,
      context
    );
    return { nextItems: [], retryCount: nextRetryCount, cancelled: true };
  }

  const deferredCancelled = await resolveDeferred503Creates({
    deferred503s,
    pendingRetry: processed.pendingRetry,
    remainingTasks,
    retryCount,
    version,
    results,
    context,
  });
  return {
    nextItems: deferredCancelled ? [] : processed.pendingRetry,
    retryCount: nextRetryCount,
    cancelled: deferredCancelled,
  };
}

async function executeBatchChunk(params: {
  chunk: PreparedBatchTask[];
  remainingTasks: PreparedBatchTask[];
  batchIndex: number;
  version: ApiVersion;
  results: ExecutionResult[];
  context: ExecutionContext;
}): Promise<{ batchThrottleCount: number; cancelled: boolean }> {
  const { chunk, remainingTasks, batchIndex, version, results, context } = params;
  let currentItems = chunk;
  let outerRetryCount = 0;
  let retryCount = 0;
  let batchThrottleCount = 0;

  while (currentItems.length > 0) {
    if (context.isPreview) {
      completePreviewItems(currentItems, results, context);
      return { batchThrottleCount, cancelled: false };
    }

    let batchResult: BatchResult;
    try {
      batchResult = await context.client.batch(
        currentItems.map((item) => item.request),
        version
      );
    } catch (error) {
      const handled = await handleOuterBatchError({
        error,
        currentItems,
        remainingTasks,
        batchIndex,
        outerRetryCount,
        version,
        results,
        context,
      });
      outerRetryCount = handled.outerRetryCount;
      batchThrottleCount += handled.throttledDelta;
      if (handled.action === "retry") continue;
      return { batchThrottleCount, cancelled: handled.action === "cancelled" };
    }

    const processed = processBatchResponses(currentItems, batchResult, retryCount, version, results, context);
    batchThrottleCount += processed.throttledCount;

    const scheduled = await scheduleBatchRetryAndVerification({
      processed,
      remainingTasks,
      retryCount,
      version,
      results,
      context,
    });
    retryCount = scheduled.retryCount;
    if (scheduled.cancelled) return { batchThrottleCount, cancelled: true };
    currentItems = scheduled.nextItems;
  }

  return { batchThrottleCount, cancelled: false };
}

/**
 * Execute a group of tasks with the same API version in batches
 */
async function executeBatchGroup(
  preparedTasks: PreparedBatchTask[],
  context: ExecutionContext,
  version: ApiVersion
): Promise<ExecutionResult[]> {
  const config = getBatchConfig();
  const results: ExecutionResult[] = [];
  const throttleState = createAdaptiveThrottleState(preparedTasks, config);
  let remainingTasks = [...preparedTasks];
  let batchIndex = 0;

  while (remainingTasks.length > 0) {
    const chunk = remainingTasks.slice(0, throttleState.currentBatchSize);
    remainingTasks = remainingTasks.slice(throttleState.currentBatchSize);
    const totalEstimatedBatches =
      batchIndex + 1 + Math.ceil(remainingTasks.length / throttleState.currentBatchSize);

    if (context.shouldCancel?.() || (await waitWhilePaused(context)) === "cancelled") {
      markPreparedTasksCancelled([...chunk, ...remainingTasks], results, context);
      break;
    }

    const batchProgress: BatchProgress = {
      isActive: true,
      currentBatch: batchIndex + 1,
      totalBatches: totalEstimatedBatches,
      itemsInBatch: chunk.length,
      apiVersion: version,
      batchStartTime: new Date(),
    };
    context.onBatchProgress?.(batchProgress);

    for (const { task } of chunk) {
      task.status = "running";
      task.startTime = new Date();
      context.onTaskStart?.(task);
    }

    const chunkOutcome = await executeBatchChunk({
      chunk,
      remainingTasks,
      batchIndex,
      version,
      results,
      context,
    });
    if (chunkOutcome.cancelled) break;

    if (context.shouldCancel?.()) {
      markPreparedTasksCancelled(remainingTasks, results, context);
      break;
    }

    updateAdaptiveThrottleState(
      throttleState,
      chunkOutcome.batchThrottleCount,
      chunk.length,
      batchIndex,
      context
    );

    if (remainingTasks.length > 0) {
      const waitResult = await sleepWithExecutionControl(throttleState.currentBatchDelay, context);
      if (waitResult === "cancelled") {
        markPreparedTasksCancelled(remainingTasks, results, context);
        break;
      }
    }

    batchIndex += 1;
  }

  return results;
}

function failPreparedTask(
  { task }: PreparedBatchTask,
  message: string,
  results: ExecutionResult[],
  context: ExecutionContext,
  errorInfo: GraphErrorInfo
): void {
  task.status = "failed";
  task.error = message;
  setTaskGraphError(task, errorInfo);
  task.endTime = new Date();
  results.push({ task, success: false, skipped: false, error: message, ...errorInfo });
  context.onTaskError?.(task, new Error(message));
}

function applyUnknownCreateDecision(params: {
  item: PreparedBatchTask;
  error: unknown;
  found: Array<FoundObject | undefined> | undefined;
  entryIndex: number;
  retriesUsed: number;
  results: ExecutionResult[];
  resend: PreparedBatchTask[];
  context: ExecutionContext;
}): void {
  const { item, error, found, entryIndex, retriesUsed, results, resend, context } = params;
  const decision = decideUnknownCreate({
    error,
    body: item.request.body,
    retriesUsed,
    tenant: found ? { read: true, found: found[entryIndex] } : { read: false },
  });

  if (decision.action === "recovered") {
    const { object } = decision;
    console.log(`[BatchExecutor] "${item.task.itemName}" was created despite the error (ID: ${object.id})`);
    item.task.status = "success";
    if (item.warning) item.task.warning = item.warning;
    item.task.endTime = new Date();
    recordCreatedObject(item.task, object.id, context);
    results.push({
      task: item.task,
      success: true,
      skipped: false,
      createdId: object.id,
      ...(item.warning ? { warning: item.warning } : {}),
    });
    context.onTaskComplete?.(item.task);
    updateCacheAfterCreate(item, { id: item.request.id, status: 201, body: object }, context);
    return;
  }

  if (decision.action === "resend") {
    console.log(`[BatchExecutor] "${item.task.itemName}" got 503 and was not found in the tenant -- queued for retry`);
    resend.push(item);
    return;
  }

  failPreparedTask(item, decision.error.message, results, context, getGraphErrorInfo(error));
}

async function resolveUnknownCreateOutcomes(
  entries: UnknownCreateOutcome[],
  context: ExecutionContext,
  version: ApiVersion,
  results: ExecutionResult[],
  retriesUsed: number
): Promise<{ status: "completed" | "cancelled"; resend: PreparedBatchTask[] }> {
  const byEndpoint = new Map<string, UnknownCreateOutcome[]>();
  for (const entry of entries) {
    const group = byEndpoint.get(entry.item.request.url) ?? [];
    group.push(entry);
    byEndpoint.set(entry.item.request.url, group);
  }

  const resend: PreparedBatchTask[] = [];
  const groups = [...byEndpoint.entries()];
  for (const [index, [endpoint, group]] of groups.entries()) {
    emitStatus(
      context,
      `Checking the tenant for ${group.length} items with an unknown create result...`,
      "warning",
      "create"
    );
    let found: Array<FoundObject | undefined> | undefined;
    try {
      found = await context.client.findCreatedObjects(
        endpoint,
        group.map(({ item }) => item.request.body),
        version
      );
    } catch (readError) {
      if (isRunCancelledError(readError)) {
        markPreparedTasksCancelled(
          [...resend, ...groups.slice(index).flatMap(([, rest]) => rest.map(({ item }) => item))],
          results,
          context
        );
        return { status: "cancelled", resend: [] };
      }
      console.warn(`[BatchExecutor] Could not read ${endpoint} to verify creates:`, readError);
    }

    group.forEach(({ item, error }, entryIndex) => {
      applyUnknownCreateDecision({
        item,
        error,
        found,
        entryIndex,
        retriesUsed,
        results,
        resend,
        context,
      });
    });
  }
  return { status: "completed", resend };
}

function isThrottleErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("429") || lower.includes("toomanyrequests") || lower.includes("throttl");
}

function pickStringArray(primary: unknown, fallback: unknown): string[] {
  const raw = primary ?? fallback;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
}

function toCachedDeviceGroup(
  id: string,
  displayName: string,
  description: string,
  created: Record<string, unknown> | undefined,
  sent: Record<string, unknown>
): DeviceGroup {
  const source = { ...sent, ...created };
  const group: DeviceGroup = {
    "@odata.type": "#microsoft.graph.group",
    id,
    displayName,
    description,
    groupTypes: pickStringArray(created?.groupTypes, sent.groupTypes),
    mailEnabled: Boolean(source.mailEnabled),
    mailNickname: typeof source.mailNickname === "string" ? source.mailNickname : "",
    securityEnabled: source.securityEnabled === undefined ? true : Boolean(source.securityEnabled),
  };
  if (typeof source.membershipRule === "string") {
    group.membershipRule = source.membershipRule;
  }
  if (source.membershipRuleProcessingState === "On" || source.membershipRuleProcessingState === "Paused") {
    group.membershipRuleProcessingState = source.membershipRuleProcessingState;
  }
  return group;
}

function toCachedDeviceFilter(
  id: string,
  displayName: string,
  description: string,
  created: Record<string, unknown> | undefined,
  sent: Record<string, unknown>
): DeviceFilter {
  const source = { ...sent, ...created };
  return {
    "@odata.type": "#microsoft.graph.deviceAndAppManagementAssignmentFilter",
    id,
    displayName,
    description,
    platform: (source.platform ?? "windows10AndLater") as DeviceFilter["platform"],
    rule: typeof source.rule === "string" ? source.rule : "",
  };
}

function toPolicyCacheEntry(
  id: string,
  name: string | undefined,
  displayName: string | undefined,
  description: string | undefined
): { id: string; name?: string; displayName?: string; description?: string } {
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

function updateCacheAfterCreate(
  { task, request }: PreparedBatchTask,
  response: BatchResponse,
  context: ExecutionContext
): void {
  const created = response.body as Record<string, unknown> | undefined;
  const sent = (request.body ?? {}) as Record<string, unknown>;
  const id = created?.id as string | undefined;
  if (!id) return;
  const name = (created?.name ?? sent.name ?? created?.displayName ?? sent.displayName) as string | undefined;
  const displayName = (created?.displayName ?? sent.displayName ?? name) as string | undefined;
  const description = (created?.description ?? sent.description) as string | undefined;

  if (task.category === "groups") {
    context.cachedIntuneGroups?.push(
      toCachedDeviceGroup(id, displayName ?? task.itemName, description ?? "", created, sent)
    );
    return;
  }
  if (task.category === "filters") {
    context.cachedFilters?.push(
      toCachedDeviceFilter(id, displayName ?? task.itemName, description ?? "", created, sent)
    );
    return;
  }
  if (task.category === "conditionalAccess") {
    context.cachedConditionalAccessPolicies?.push(toPolicyCacheEntry(id, undefined, displayName, undefined));
    return;
  }

  getPolicyTypeSpecByEndpoint(request.url)?.pushToCache(
    context,
    toPolicyCacheEntry(id, name, displayName, description)
  );
}

const CATEGORY_EXECUTION_CAPABILITIES: Partial<
  Record<TaskCategory, { batchCreate: boolean; parallelDelete: boolean }>
> = {
  groups: { batchCreate: true, parallelDelete: true },
  filters: { batchCreate: true, parallelDelete: true },
  // Compliance creates stay sequential because Graph $batch is unreliable for compliance POSTs,
  // while compliance policy deletes (excluding compliance scripts) safely run in parallel.
  compliance: { batchCreate: false, parallelDelete: true },
  // Conditional Access creates batch cleanly, while deletes stay sequential for state re-checks.
  conditionalAccess: { batchCreate: true, parallelDelete: false },
  baseline: { batchCreate: true, parallelDelete: true },
  cisBaseline: { batchCreate: true, parallelDelete: true },
};

/**
 * Check if a task category supports Graph $batch create execution.
 */
export function supportsBatchCreate(category: string): boolean {
  return CATEGORY_EXECUTION_CAPABILITIES[category as TaskCategory]?.batchCreate === true;
}

/**
 * Check if a task category supports parallel delete execution.
 */
export function supportsParallelDelete(category: string): boolean {
  return CATEGORY_EXECUTION_CAPABILITIES[category as TaskCategory]?.parallelDelete === true;
}

type PolicyExistsPolicyType = CISPolicyType | "ConditionalAccess";

function findConditionalAccessInCache(
  policyName: string,
  policies: ExecutionContext["cachedConditionalAccessPolicies"]
): { id: string; name?: string; displayName?: string } | undefined {
  if (!policies) return undefined;
  const lowerName = policyName.toLowerCase();
  const normalizedPolicyName = normalizeName(policyName);
  const direct = findByNamePrecedence(policies, lowerName, normalizedPolicyName, (p) => p.displayName, false);
  if (direct) return direct;
  const suffixed = policies.find((policy) => {
    const policyLower = policy.displayName?.toLowerCase();
    return (
      policyLower === `${lowerName} [intune hydration kit]` ||
      policyLower === `${lowerName} [imported by intune hydration kit]`
    );
  });
  return suffixed ?? findHydrationConditionalAccessPolicy(policies, policyName) ?? undefined;
}

function findPolicyTypeInCache(
  policyType: CISPolicyType,
  policyName: string,
  context: ExecutionContext,
  logPrefix: string,
  hasEvidence: boolean
): { status: "unloaded" } | { status: "checked"; match?: { id: string; name?: string; displayName?: string } } {
  const spec = POLICY_TYPE_SPECS[policyType];
  const primaryCache = getPolicyCacheEntries(context, spec.cacheKey);
  if (!primaryCache) {
    console.warn(`${logPrefix} ${policyType} cache is not loaded - "${policyName}" goes to sequential execution`);
    return { status: "unloaded" };
  }

  const lowerName = policyName.toLowerCase();
  const normalizedName = normalizeName(policyName);
  const useBaselineMatch = hasEvidence && Boolean(spec.baselineEvidenceType);
  const primaryMatch = useBaselineMatch
    ? findBaselineMatch(spec.baselineEvidenceType ?? policyType, policyName, primaryCache)
    : findByNamePrecedence(primaryCache, lowerName, normalizedName, (item) => getPolicyEntryName(spec, item), false);
  if (primaryMatch) return { status: "checked", match: primaryMatch };

  if (spec.fallbackCacheKey) {
    const fallbackCache = getPolicyCacheEntries(context, spec.fallbackCacheKey);
    if (!fallbackCache) {
      console.warn(`${logPrefix} SettingsCatalog cache is not loaded - "${policyName}" goes to sequential execution`);
      return { status: "unloaded" };
    }
    const fallbackMatch = findByNamePrecedence(fallbackCache, lowerName, normalizedName, (item) => item.name, false);
    return fallbackMatch !== undefined ? { status: "checked", match: fallbackMatch } : { status: "checked" };
  }

  return { status: "checked" };
}

/**
 * Check if a policy already exists in the prefetched tenant cache.
 * Returns undefined when a required cache was not loaded (caller falls back to sequential).
 */
async function policyExistsInCache(
  policyType: PolicyExistsPolicyType,
  policyName: string,
  context: ExecutionContext,
  logPrefix = "[BatchExecutor]",
  evidence?: { task: HydrationTask; template: Record<string, unknown> }
): Promise<boolean | undefined> {
  if (policyType === "ConditionalAccess") {
    if (!context.cachedConditionalAccessPolicies) {
      console.warn(`${logPrefix} ConditionalAccess cache is not loaded - "${policyName}" goes to sequential execution`);
      return undefined;
    }
    const match = findConditionalAccessInCache(policyName, context.cachedConditionalAccessPolicies);
    if (!match) return false;
    console.log(`${logPrefix} ConditionalAccess already exists (cache hit), skipping: "${policyName}"`);
    return true;
  }

  const lookup = findPolicyTypeInCache(policyType, policyName, context, logPrefix, Boolean(evidence));
  if (lookup.status === "unloaded") return undefined;
  if (!lookup.match) return false;

  if (evidence) {
    await recordBaselineMatch(evidence.task, evidence.template, lookup.match, policyType, context.client);
  }
  console.log(
    `${logPrefix} ${policyType} already exists (cache hit), skipping: "${policyName}" (matched: "${lookup.match.name ?? lookup.match.displayName}")`
  );
  return true;
}
