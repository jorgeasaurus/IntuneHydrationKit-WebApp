/**
 * The web app side of the weekly tenant smoke test. It runs the app's own engine
 * (buildTaskQueueAsync, then executeTasks, the same calls as hooks/useHydrationExecution.tsx)
 * in Node, for one slice and one phase, with an app-only token and a strict run prefix.
 *
 *   npm run smoke -- --mode <offline|dry-run|live> --slice <core|apps|cis>
 *     --phase <create|delete-plan|delete> --out <dir> [--prefix "[smokeweb] "] [--state <file>]
 *
 * See scripts/smoke/README.md for the environment, the output files and the exit codes.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { getBatchConfig } from "@/lib/config/batchConfig";
import { createGraphClient } from "@/lib/graph/client";
import { validatePrerequisites } from "@/lib/graph/prerequisites";
import { configureWin32UploadRelay } from "@/lib/graph/win32Apps";
import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import { deriveExecutionOutcome } from "@/lib/hydration/executionOutcome";
import { createSummary, generateJSONReport, generateMarkdownReport } from "@/lib/hydration/reporter";
import { createRunProvenance } from "@/lib/hydration/runProvenance";
import { createRunTelemetry } from "@/lib/hydration/runTelemetry";
import type { ExecutionContext } from "@/lib/hydration/types";
import { clearCategoryCache, getAllTemplateCacheKeys } from "@/lib/templates/loader";
import { installPublicFileFetch } from "@/lib/templates/serverCatalog";
import { IMPORT_PREFIX, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import { getWin32AppTemplates } from "@/templates/win32Apps";
import type { CategorySelections, TaskCategory } from "@/types/hydration";
import { createCreatedObjectRecorder, type CreatedObjectRecord } from "./createdObjects";
import { findUnsafeTargets, resolveWouldDeleteTargets } from "./deletePlan";
import { JsdomDOMParser } from "./domParser";
import {
  FAKE_TENANT_ID,
  createFakeGraphTenant,
  readFakeTenantState,
  writeFakeTenantState,
  type FakeGraphTenant,
  type RecordedRequest,
} from "./fakeGraph";
import { TenantGuardError, assertTenant, createFetchGate, redactSecrets, type TenantIdentity } from "./guard";
import { seedHostileTenant } from "./hostileTenant";
import {
  SMOKE_MODES,
  SMOKE_PHASES,
  SMOKE_SLICES,
  buildCreatedIds,
  buildSmokeResults,
  emptyResults,
  getSmokeTag,
  type CreatedId,
  type DeleteTargetRef,
  type RunMetadata,
  type SmokeMode,
  type SmokePhase,
  type SmokeResults,
  type SmokeSlice,
} from "./results";
import { inProcessWin32UploadRelay } from "./win32UploadRelay";

export const DEFAULT_SMOKE_PREFIX = "[smokeweb] ";
/** The app ID in the offline token. Offline mode needs no environment. */
export const OFFLINE_CLIENT_ID = "5a0b1e00-0000-4000-8000-0000000c11e7";

const CORE_CATEGORIES: TaskCategory[] = [
  "groups",
  "filters",
  "compliance",
  "appProtection",
  "conditionalAccess",
  "enrollment",
  "notification",
  "baseline",
];

export type SmokeExitCode = 0 | 1 | 2 | 3;

export interface SmokeRunRequest {
  mode: SmokeMode;
  slice: SmokeSlice;
  phase: SmokePhase;
  /** Folder for report.json, report.md, smoke-results.json and created-ids.json. */
  out: string;
  /** Run prefix, default "[smokeweb] ". A bracketed tag and one space; "[IHD] " is refused. */
  prefix?: string;
  /** Offline only: the fake tenant file. Default: fake-tenant.json in the parent folder of `out`. */
  state?: string;
  /** Default process.env. Reads SMOKE_GRAPH_TOKEN, EXPECTED_TENANT_ID, SMOKE_CLIENT_ID, SMOKE_TOOL_SHA, GITHUB_SHA. */
  env?: Record<string, string | undefined>;
  /** Tests: the Graph and Azure transport of a dry-run or live run, instead of the network. */
  transport?: typeof fetch;
  /** Tests: the engine's waits between batches and tasks, and its polls, take no time. */
  fastClock?: boolean;
  /** Tests: a narrower selection than the full one of the slice. */
  categorySelections?: CategorySelections;
  /** Progress lines. Default: console.log with a "[Smoke]" label. Tokens are redacted first. */
  log?: (line: string) => void;
}

export interface SmokeRunResult {
  exitCode: SmokeExitCode;
  results: SmokeResults;
  createdIds: CreatedId[];
  /** Offline only: every request that the fake tenant answered in this phase. */
  requests: RecordedRequest[];
}

class UsageError extends Error {}
/** The run stopped before or during execution for a reason that is not a guard failure. Exit code 1. */
class AbortRunError extends Error {}

const USAGE =
  'Usage: npm run smoke -- --mode <offline|dry-run|live> --slice <core|apps|cis> --phase <create|delete-plan|delete> --out <dir> [--prefix "[smokeweb] "] [--state <file>]';

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T {
  if (value && (allowed as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`--${name} must be one of ${allowed.join(", ")}${value ? `, not "${value}"` : ""}.`);
}

/** Parse the CLI arguments. Throws on an unknown flag, a missing flag or an unknown value. */
export function parseSmokeArgs(argv: string[]): SmokeRunRequest {
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        mode: { type: "string" },
        slice: { type: "string" },
        phase: { type: "string" },
        out: { type: "string" },
        prefix: { type: "string" },
        state: { type: "string" },
      },
    }) as { values: Record<string, string | undefined> });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (!values.out) throw new UsageError("--out is required.");
  return {
    mode: oneOf("mode", values.mode, SMOKE_MODES),
    slice: oneOf("slice", values.slice, SMOKE_SLICES),
    phase: oneOf("phase", values.phase, SMOKE_PHASES),
    out: values.out,
    ...(values.prefix !== undefined ? { prefix: values.prefix } : {}),
    ...(values.state !== undefined ? { state: values.state } : {}),
  };
}

function unsignedJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.`;
}

/** The identity of an offline run: an unsigned app-only token for the fake tenant. */
function offlineIdentity(): TenantIdentity {
  const token = unsignedJwt({ tid: FAKE_TENANT_ID, appid: OFFLINE_CLIENT_ID, roles: ["DeviceManagementConfiguration.ReadWrite.All"] });
  return { token, tenantId: FAKE_TENANT_ID, clientId: OFFLINE_CLIENT_ID };
}

function identityFromEnv(env: Record<string, string | undefined>): TenantIdentity {
  const missing = ["SMOKE_GRAPH_TOKEN", "EXPECTED_TENANT_ID", "SMOKE_CLIENT_ID"].filter((name) => !env[name]);
  if (missing.length > 0) throw new TenantGuardError(`${missing.join(", ")} not set.`);
  return { token: env.SMOKE_GRAPH_TOKEN!, tenantId: env.EXPECTED_TENANT_ID!, clientId: env.SMOKE_CLIENT_ID! };
}

/** Make every setTimeout of the run fire at once. Returns the function that restores the clock. */
function installFastClock(): () => void {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, _delay?: number, ...args: unknown[]) =>
    original(handler, 0, ...args)) as unknown as typeof setTimeout;
  return () => {
    globalThis.setTimeout = original;
  };
}

/** Use a fetch for the rest of the run. Returns the function that restores the previous one. */
function replaceFetch(next: typeof fetch): () => void {
  const previous = globalThis.fetch;
  globalThis.fetch = next;
  return () => {
    globalThis.fetch = previous;
  };
}

function installDomParser(): () => void {
  if (globalThis.DOMParser) return () => {};
  Object.assign(globalThis, { DOMParser: JsdomDOMParser });
  return () => {
    Reflect.deleteProperty(globalThis, "DOMParser");
  };
}

function clearTemplateCaches(): void {
  for (const key of getAllTemplateCacheKeys()) clearCategoryCache(key.replace("intune-hydration-templates-", ""));
}

/** The categories and selection of a slice: everything the wizard offers, opt-in WinGet apps included. */
function getSliceScope(slice: SmokeSlice, override?: CategorySelections): { categories: TaskCategory[]; categorySelections?: CategorySelections } {
  switch (slice) {
    case "core":
      return { categories: CORE_CATEGORIES, categorySelections: override };
    case "apps":
      return {
        categories: ["win32Apps"],
        categorySelections: override ?? { win32Apps: { selectedItems: getWin32AppTemplates().map((template) => template.displayName) } },
      };
    case "cis":
      return { categories: ["cisBaseline"], categorySelections: override };
  }
}

function countOutcomes(results: SmokeResults): string {
  const counts = new Map<string, number>();
  for (const item of results.items) counts.set(item.outcome, (counts.get(item.outcome) ?? 0) + 1);
  return [...counts].map(([outcome, count]) => `${outcome} ${count}`).join(", ") || "no items";
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Run one phase of one slice. Never throws: a guard failure, a harness error or a refused write
 * gives an exit code and, because the output folder is known, results with `aborted: true`.
 */
export async function runSmoke(request: SmokeRunRequest): Promise<SmokeRunResult> {
  const env = request.env ?? process.env;
  const prefix = request.prefix ?? DEFAULT_SMOKE_PREFIX;
  const out = path.resolve(request.out);
  const { mode, slice, phase } = request;
  const isPreview = mode === "dry-run" || phase === "delete-plan";
  const operationMode = phase === "create" ? "create" : "delete";
  const metadata: RunMetadata = { slice, phase, mode, prefix, toolSha: env.SMOKE_TOOL_SHA || env.GITHUB_SHA || null };
  const statePath = mode === "offline" ? path.resolve(request.state ?? path.join(path.dirname(out), "fake-tenant.json")) : undefined;

  let identity: TenantIdentity | undefined;
  const redact = (text: string) => redactSecrets(text, identity?.token);
  const log = (line: string) => (request.log ?? ((text: string) => console.log(`[Smoke] ${text}`)))(redact(line));

  const undo: Array<() => void> = [];
  let fake: FakeGraphTenant | undefined;
  let created: () => CreatedObjectRecord[] = () => [];
  let exitCode: SmokeExitCode = 0;
  let results: SmokeResults;
  const startedAt = Date.now();
  await mkdir(out, { recursive: true });
  log(`${mode} ${slice} ${phase}, prefix "${prefix}", output ${out}`);

  try {
    // The same check as configureImportPrefix, and never the default prefix: a strict run with
    // "[IHD] " would treat every kit object in the tenant as its own.
    if (!/^\[[A-Za-z0-9][A-Za-z0-9-]{0,18}\] $/.test(prefix) || prefix === IMPORT_PREFIX) {
      throw new UsageError(`--prefix must be a bracketed tag and one space other than "${IMPORT_PREFIX}", for example "${DEFAULT_SMOKE_PREFIX}".`);
    }
    // Each phase starts like a new process: no Win32 creation hint from an earlier phase.
    globalThis.sessionStorage?.clear();
    if (request.fastClock) undo.push(installFastClock());

    let transport: typeof fetch;
    if (statePath) {
      const state = await readFakeTenantState(statePath);
      fake = createFakeGraphTenant(state);
      if (!state) {
        seedHostileTenant(fake, prefix);
        log(`New fake tenant ${statePath} with ${fake.seededIds().size} hostile objects`);
      }
      identity = offlineIdentity();
      transport = fake.fetch;
    } else {
      identity = identityFromEnv(env);
      transport = request.transport ?? globalThis.fetch;
    }
    const tenant = identity;

    // Bottom up: the transport, the write gate, the created-object recorder, the file-backed fetch.
    const gate = createFetchGate(transport, !isPreview);
    const recorder = createCreatedObjectRecorder(gate.fetch);
    created = recorder.created;
    undo.push(replaceFetch(recorder.fetch));
    await assertTenant(globalThis.fetch, tenant);
    gate.open();
    log(`Tenant guard passed for tenant ${tenant.tenantId}`);

    undo.push(installPublicFileFetch(), installDomParser(), configureWin32UploadRelay(inProcessWin32UploadRelay));
    undo.push(configureImportPrefix({ prefix, strict: true }));

    const batchConfig = getBatchConfig();
    const telemetry = createRunTelemetry(batchConfig.defaultBatchSize, batchConfig.enableBatching);
    const client = createGraphClient({ getToken: async () => tenant.token }, telemetry.onBatchDispatch, recorder.recordRecovered);

    // The wizard's pre-flight check (TenantConfig.tsx): no run without an Intune licence.
    const prerequisites = await validatePrerequisites(client);
    if (!prerequisites.isValid || !prerequisites.licenses) {
      throw new AbortRunError(`Pre-flight check failed: ${prerequisites.errors.join("; ") || "no licence information"}`);
    }
    const { licenses } = prerequisites;
    log(
      `Licences: Intune yes, Conditional Access ${licenses.hasConditionalAccessLicense ? "yes" : "no"}, ` +
        `Premium P2 ${licenses.hasPremiumP2License ? "yes" : "no"}, driver updates ${licenses.hasWindowsDriverUpdateLicense ? "yes" : "no"}`
    );

    const scope = getSliceScope(slice, request.categorySelections);
    const startTime = new Date();
    const tasks = await buildTaskQueueAsync(scope.categories, operationMode, { categorySelections: scope.categorySelections });
    if (tasks.length === 0) throw new AbortRunError("The task queue is empty.");
    log(`${tasks.length} tasks queued`);

    const context: ExecutionContext = {
      client,
      tenantId: tenant.tenantId,
      operationMode,
      isPreview,
      stopOnFirstError: false,
      updateExisting: false,
      importPrefix: prefix,
      strictPrefix: true,
      hasConditionalAccessLicense: licenses.hasConditionalAccessLicense,
      hasPremiumP2License: licenses.hasPremiumP2License,
      hasWindowsDriverUpdateLicense: licenses.hasWindowsDriverUpdateLicense,
      hasWindowsRemediationLicense: licenses.hasWindowsRemediationLicense,
      hasWindowsAutopatchLicense: licenses.hasWindowsAutopatchLicense,
      hasCloudPkiLicense: licenses.hasCloudPkiLicense,
      hasEndpointPrivilegeManagementLicense: licenses.hasEndpointPrivilegeManagementLicense,
      hasDefenderForEndpointLicense: licenses.hasDefenderForEndpointLicense,
      onSequentialTask: telemetry.onSequentialTask,
      onStatusUpdate: (message) => {
        if (message.type === "warning" || message.type === "error") log(message.message);
      },
    };
    await executeTasks(tasks.filter((task) => task.status === "pending"), context);

    const endTime = new Date();
    const summary = createSummary(tenant.tenantId, operationMode, startTime, endTime, tasks, telemetry.snapshot(), undefined, createRunProvenance());
    const outcome = deriveExecutionOutcome(tasks);
    const reportOutcome = outcome === "failed" ? "completedWithIssues" : outcome;
    await writeFile(path.join(out, "report.json"), generateJSONReport(summary, tasks, reportOutcome, isPreview));
    await writeFile(path.join(out, "report.md"), generateMarkdownReport(summary, tasks, reportOutcome, isPreview));

    let deleteTargets = new Map<string, DeleteTargetRef[]>();
    if (operationMode === "delete" && isPreview) deleteTargets = await resolveWouldDeleteTargets(tasks, context);
    results = buildSmokeResults(metadata, tasks, isPreview, created(), deleteTargets);

    const problems = [
      ...(results.abortMessage ? [results.abortMessage] : []),
      ...(gate.refused.length > 0 ? [`The write gate refused ${gate.refused.length} request(s), for example ${gate.refused[0]}.`] : []),
      ...(fake && fake.unhandled.length > 0 ? [`The fake tenant could not answer ${fake.unhandled.length} request(s), for example ${fake.unhandled[0]}.`] : []),
    ];
    if (problems.length > 0) {
      results = { ...results, aborted: true, abortMessage: redact(problems.join(" ")) };
      exitCode = 1;
    }
    const unsafe = phase === "delete-plan" ? findUnsafeTargets(deleteTargets, getSmokeTag(prefix)) : [];
    if (unsafe.length > 0) {
      log(`The delete plan holds ${unsafe.length} object(s) that are not smoke-named for ${getSmokeTag(prefix)}:`);
      for (const name of unsafe) log(`  ${JSON.stringify(name)}`);
      // A harness error (exit 1) wins: the plan of a run that did not finish cleanly is not the finding.
      if (exitCode === 0) exitCode = 3;
    }
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    exitCode = error instanceof TenantGuardError ? 2 : 1;
    log(exitCode === 2 ? `Tenant guard failed: ${message}` : `Run stopped: ${message}`);
    if (error instanceof UsageError) log(USAGE);
    results = emptyResults(metadata, exitCode === 2 ? `Tenant guard failed: ${message}` : message);
  } finally {
    for (const restore of undo.toReversed()) restore();
    clearTemplateCaches();
    if (fake && statePath) await writeFakeTenantState(statePath, fake);
  }

  const createdIds = buildCreatedIds(created(), results);
  await writeJson(path.join(out, "smoke-results.json"), results);
  await writeJson(path.join(out, "created-ids.json"), createdIds);
  log(
    `Exit ${exitCode} after ${((Date.now() - startedAt) / 1000).toFixed(1)} s: ${results.items.length} items (${countOutcomes(results)}), ` +
      `${createdIds.length} created ids${results.aborted ? `, aborted: ${results.abortMessage}` : ""}`
  );
  return { exitCode, results, createdIds, requests: fake?.requests ?? [] };
}

export async function main(argv: string[]): Promise<SmokeExitCode> {
  let request: SmokeRunRequest;
  try {
    request = parseSmokeArgs(argv);
  } catch (error) {
    console.error(`[Smoke] ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 1;
  }
  return (await runSmoke(request)).exitCode;
}

// tsx runs this file as the entry point; a test that imports it does not start a run.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`[Smoke] ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
      process.exit(1);
    }
  );
}
