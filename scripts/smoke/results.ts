/**
 * The normalized smoke results (smoke-results.v1, the schema in the module's smoke/ folder), the
 * created-ids list, and the smoke-name rule of the build contract.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { DELETE_REASONS } from "@/lib/hydration/deleteResolver";
import {
  AGENT_LICENSE_SKIP_REASON,
  RETIRED_AGENT_CONDITION_SKIP_REASON,
  getPrivatePreviewSkipReason,
} from "@/lib/hydration/conditionalAccessBatch";
import { NO_DEP_TOKEN_SKIP_REASON } from "@/lib/graph/enrollment";
import { LICENSE_SKIP_REASONS } from "@/lib/hydration/utils";
import packageInfo from "@/package.json";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import moduleParity from "@/templates/moduleParity.json";
import type { HydrationTask, TaskCategory } from "@/types/hydration";
import type { CreatedObjectRecord } from "./createdObjects";

export const SMOKE_MODES = ["offline", "dry-run", "live"] as const;
export const SMOKE_SLICES = ["core", "apps", "cis"] as const;
export const SMOKE_PHASES = ["create", "delete-plan", "delete"] as const;
export type SmokeMode = (typeof SMOKE_MODES)[number];
export type SmokeSlice = (typeof SMOKE_SLICES)[number];
export type SmokePhase = (typeof SMOKE_PHASES)[number];

export const SMOKE_OUTCOMES = [
  "created",
  "updated",
  "skipped-exists",
  "skipped-gated",
  "skipped-inuse",
  "skipped-other",
  "failed",
  "deleted",
  "would-create",
  "would-delete",
] as const;
export type SmokeOutcome = (typeof SMOKE_OUTCOMES)[number];

export interface SmokeItem {
  category: string;
  templatePath: string | null;
  name: string;
  rawName: string | null;
  objectType: string | null;
  outcome: SmokeOutcome;
  graphStatus: number | null;
  graphCode: string | null;
  subCode: string | null;
  message: string | null;
  id: string | null;
  /** Win32 app creates only: the apps that the create made, the published one included. Absent otherwise. */
  attempts?: number;
}

export interface SmokeResults {
  schema: "smoke-results.v1";
  tool: "webapp";
  toolVersion: string;
  toolSha: string | null;
  catalogSha: string | null;
  slice: SmokeSlice;
  phase: SmokePhase;
  mode: SmokeMode;
  prefix: string;
  aborted: boolean;
  abortMessage: string | null;
  items: SmokeItem[];
}

/** One entry of created-ids.json: an object the run created, with the URL that deletes it. */
export interface CreatedId {
  category: string | null;
  objectType: string;
  id: string;
  rawName: string | null;
  url: string;
}

/** A tenant object that a delete task resolved to. */
export interface DeleteTargetRef {
  id: string;
  name: string;
  url: string;
}

export interface RunMetadata {
  slice: SmokeSlice;
  phase: SmokePhase;
  mode: SmokeMode;
  prefix: string;
  toolSha: string | null;
}

/** The smoke tag of a prefix: "[smokeweb] " → "[smokeweb]". */
export function getSmokeTag(prefix: string): string {
  return prefix.trim();
}

/** Smoke-named for the tag: starts with "<tag> " or ends with " - <tag>", case included. */
export function isSmokeNamed(name: string, tag: string): boolean {
  return name.startsWith(`${tag} `) || name.endsWith(` - ${tag}`);
}

export function removeSmokeTag(name: string, tag: string): string {
  if (name.startsWith(`${tag} `)) return name.slice(tag.length + 1);
  if (name.endsWith(` - ${tag}`)) return name.slice(0, -(tag.length + 3));
  return name;
}

const PUBLIC_DIR = path.join(process.cwd(), "public");

/** The module commit that the synced templates come from (public/IntuneTemplates/.module-ref), or null. */
export function readCatalogSha(): string | null {
  try {
    return readFileSync(path.join(PUBLIC_DIR, "IntuneTemplates", ".module-ref"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function emptyResults(metadata: RunMetadata, abortMessage: string | null): SmokeResults {
  return {
    schema: "smoke-results.v1",
    tool: "webapp",
    toolVersion: packageInfo.version,
    toolSha: metadata.toolSha,
    catalogSha: readCatalogSha(),
    slice: metadata.slice,
    phase: metadata.phase,
    mode: metadata.mode,
    prefix: metadata.prefix,
    aborted: abortMessage !== null,
    abortMessage,
    items: [],
  };
}

const IMPORT_KEYS = moduleParity.taskCategoryToImportKeys as Record<TaskCategory, string[]>;
const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

interface TemplateFile {
  /** Relative to the module's Templates/ folder, with "/". */
  path: string;
  importKey: string;
}

type RawTemplate = {
  displayName?: string;
  name?: string;
  groups?: Array<{ displayName?: string }>;
  filters?: Array<{ displayName?: string }>;
  deviceCompliancePolicyScriptDefinition?: { displayName?: string };
};

/** Unprefixed object names that a template file gives, the way lib/templates/loader.ts names them. */
function templateNames(category: TaskCategory, file: string, raw: RawTemplate): string[] {
  const names = [...(raw.groups ?? []), ...(raw.filters ?? [])].map((entry) => entry.displayName);
  names.push(raw.displayName, raw.name);
  if (category === "conditionalAccess" && !raw.displayName) names.push(path.basename(file, ".json"));
  if (category === "compliance" && raw.deviceCompliancePolicyScriptDefinition) {
    names.push(raw.deviceCompliancePolicyScriptDefinition.displayName || `${raw.displayName} Script`);
  }
  return names.filter((name): name is string => typeof name === "string" && name.length > 0);
}

let templateIndex: Map<TaskCategory, Map<string, TemplateFile>> | undefined;

/** Template file of each unprefixed object name, per category, for the categories without a path on the task. */
function getTemplateIndex(): Map<TaskCategory, Map<string, TemplateFile>> {
  if (templateIndex) return templateIndex;
  const sources: Array<[TaskCategory, string, string[]]> = [
    ["groups", "dynamicGroups", templateCatalog.dynamicGroups.map((entry) => entry.path)],
    ["groups", "staticGroups", templateCatalog.staticGroups.map((entry) => entry.path)],
    ["filters", "deviceFilters", templateCatalog.filters.map((entry) => entry.path)],
    ["compliance", "complianceTemplates", templateCatalog.compliance],
    ["conditionalAccess", "conditionalAccess", templateCatalog.conditionalAccess],
    ["appProtection", "appProtection", templateCatalog.appProtection],
    ["enrollment", "enrollmentProfiles", templateCatalog.enrollment],
    ["notification", "notificationTemplates", templateCatalog.notification],
    ["securityBaselines", "securityBaselines", templateCatalog.securityBaselines],
    [
      "endpointPrivilegeManagement",
      "endpointPrivilegeManagement",
      templateCatalog.endpointPrivilegeManagement,
    ],
    ["maintenanceWindows", "maintenanceWindows", templateCatalog.maintenanceWindows],
    ["windowsUpdates", "windowsUpdates", templateCatalog.windowsUpdates],
    ["cloudPki", "cloudPki", templateCatalog.cloudPki],
  ];
  templateIndex = new Map();
  for (const [category, importKey, files] of sources) {
    const byName = templateIndex.get(category) ?? new Map<string, TemplateFile>();
    templateIndex.set(category, byName);
    for (const file of files) {
      const raw = JSON.parse(readFileSync(path.join(PUBLIC_DIR, "IntuneTemplates", file), "utf8").replace(/^﻿/, "")) as RawTemplate;
      for (const name of templateNames(category, file, raw)) byName.set(normalizeName(name), { path: file, importKey });
    }
  }
  return templateIndex;
}

/** Module import key and template path of a task. */
function locateTemplate(task: HydrationTask, name: string): { category: string; templatePath: string | null } {
  const defaultKey = IMPORT_KEYS[task.category][0];
  if (task.category === "baseline") {
    return { category: defaultKey, templatePath: task.templatePath ? `OpenIntuneBaseline/${task.templatePath}` : null };
  }
  if (task.category === "cisBaseline") {
    return { category: defaultKey, templatePath: task.templatePath ? `CISBaselines/${task.templatePath}` : null };
  }
  const file = getTemplateIndex().get(task.category)?.get(normalizeName(name));
  return { category: file?.importKey ?? defaultKey, templatePath: file?.path ?? null };
}

const PRIVATE_PREVIEW_REASON_START = getPrivatePreviewSkipReason("");
const GATED_REASONS = new Set<string>([
  ...Object.values(LICENSE_SKIP_REASONS),
  AGENT_LICENSE_SKIP_REASON,
  RETIRED_AGENT_CONDITION_SKIP_REASON,
  NO_DEP_TOKEN_SKIP_REASON,
]);

/** The Graph error number behind a blocked skip that keeps a readable reason instead of the Graph message. */
function knownSubCode(reason: string): string | null {
  if (reason === AGENT_LICENSE_SKIP_REASON) return "1267";
  if (reason === RETIRED_AGENT_CONDITION_SKIP_REASON) return "1342";
  if (reason.startsWith(PRIVATE_PREVIEW_REASON_START)) return "1101";
  return null;
}

function isInUseReason(reason: string): boolean {
  const assigned = /^Policy has (\d+) active assignment/.exec(reason);
  return (
    (assigned !== null && reason === DELETE_REASONS.assigned(Number(assigned[1]))) ||
    reason === DELETE_REASONS.filterInUse ||
    reason === DELETE_REASONS.complianceScriptInUse ||
    reason.startsWith("Notification template is used by ") ||
    /^Policy state is ".*"\. Disable the policy before you delete it\.$/.test(reason)
  );
}

function blockedOutcome(reason: string): SmokeOutcome {
  if (GATED_REASONS.has(reason) || reason.startsWith(PRIVATE_PREVIEW_REASON_START)) {
    return "skipped-gated";
  }
  return isInUseReason(reason) ? "skipped-inuse" : "skipped-other";
}

/** The outcome of a finished task, or null for a task that never finished (pending or running). */
export function getSmokeOutcome(task: HydrationTask, isPreview: boolean): SmokeOutcome | null {
  switch (task.status) {
    case "success":
      if (task.operation === "delete") return isPreview ? "would-delete" : "deleted";
      if (isPreview) return "would-create";
      return task.update ? "updated" : "created";
    case "failed":
      return "failed";
    case "skipped":
      if (task.skipKind === "noOp") return task.operation === "create" ? "skipped-exists" : "skipped-other";
      if (task.skipKind === "blocked") return blockedOutcome((task.error ?? "").replace(/^Would skip: /, ""));
      return "skipped-other";
    default:
      return null;
  }
}

// GraphClient puts "[<status>] " in front of each single-request error message
// ("[400] 1267: ..."), so the regex accepts that prefix. The module's Get-SmokeSubCode does not
// accept it, because no module result Status has the prefix.
const SUB_CODE = /^\s*(?:\[\d+\]\s*)?(\d{3,5})\s*:/;

export function getSubCode(message: string | undefined): string | null {
  if (!message) return null;
  return knownSubCode(message.replace(/^Would skip: /, "")) ?? SUB_CODE.exec(message)?.[1] ?? null;
}

const collectionOf = (url: string) => url.replace(/^https:\/\/graph\.microsoft\.com\/(?:v1\.0|beta)/, "").replace(/\/[^/]+$/, "").slice(1);

/**
 * The results of a finished run. A task that did not finish makes the results aborted.
 * `created` are the objects the run created (their Graph collection is the object type), and
 * `deleteTargets` the objects that the delete-plan check resolved for each task.
 */
export function buildSmokeResults(
  metadata: RunMetadata,
  tasks: HydrationTask[],
  isPreview: boolean,
  created: CreatedObjectRecord[],
  deleteTargets: ReadonlyMap<string, DeleteTargetRef[]> = new Map()
): SmokeResults {
  const tag = getSmokeTag(metadata.prefix);
  const createdById = new Map(created.map((record) => [record.id, record]));
  const unfinished: string[] = [];
  const items: SmokeItem[] = [];
  for (const task of tasks) {
    const outcome = getSmokeOutcome(task, isPreview);
    if (!outcome) {
      unfinished.push(task.itemName);
      continue;
    }
    const target = deleteTargets.get(task.id)?.[0];
    const id = task.createdObject?.id ?? target?.id ?? null;
    const record = id ? createdById.get(id) : undefined;
    const name = removeSmokeTag(task.itemName, tag) || task.itemName;
    items.push({
      ...locateTemplate(task, name),
      name,
      rawName: task.itemName,
      objectType: record?.collection.slice(1) ?? (target ? collectionOf(target.url) : null),
      outcome,
      graphStatus: task.errorStatus ?? null,
      graphCode: task.errorCode ?? null,
      subCode: getSubCode(task.error),
      message: task.error ?? null,
      id,
      ...(task.attempts ? { attempts: task.attempts } : {}),
    });
  }
  const abortMessage = unfinished.length > 0 ? `${unfinished.length} task(s) did not finish, for example "${unfinished[0]}".` : null;
  return { ...emptyResults(metadata, abortMessage), items };
}

/** created-ids.json: each created object, with the category of the task that created it when one did. */
export function buildCreatedIds(created: CreatedObjectRecord[], results: SmokeResults): CreatedId[] {
  const categoryById = new Map(results.items.filter((item) => item.id).map((item) => [item.id, item.category]));
  const scriptCategory = IMPORT_KEYS.compliance[0];
  return created.map((record) => ({
    category:
      categoryById.get(record.id) ??
      (record.collection === "/deviceManagement/deviceComplianceScripts" ? scriptCategory : null),
    objectType: record.collection.slice(1),
    id: record.id,
    rawName: record.rawName,
    url: record.url,
  }));
}
