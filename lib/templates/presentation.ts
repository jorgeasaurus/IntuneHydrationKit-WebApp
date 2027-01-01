/**
 * Shared pure presentation helpers for template catalog and detail views.
 */

import type { TemplateDocumentationItem } from "@/lib/templates/catalog";

export interface TemplatePayloadHighlight {
  label: string;
  value: string;
}

export interface Win32ScriptEntry {
  key: "detectionScriptContent" | "installScriptContent" | "uninstallScriptContent";
  title: string;
  content: string;
}

const WIN32_SCRIPTS = [
  { key: "detectionScriptContent", title: "Detection script" },
  { key: "installScriptContent", title: "Install script" },
  { key: "uninstallScriptContent", title: "Uninstall script" },
] as const;

const PREFERRED_HIGHLIGHT_KEYS = [
  "@odata.type",
  "packageIdentifier",
  "publisher",
  "version",
  "setupFilePath",
  "installCommandLine",
  "uninstallCommandLine",
  "applicableArchitectures",
  "allowAvailableUninstall",
  "state",
  "membershipRule",
  "rule",
  "mailNickname",
  "osMinimumVersion",
  "technologies",
  "platforms",
  "priority",
] as const;

const PREFERRED_HIGHLIGHT_KEY_SET = new Set<string>(PREFERRED_HIGHLIGHT_KEYS);

const IGNORED_HIGHLIGHT_KEYS = new Set<string>([
  "displayName",
  "name",
  "description",
  "_oibPlatform",
  "_oibPolicyType",
  "_oibFilePath",
  "_cisCategory",
  "_cisSubcategory",
  "_cisFilePath",
  "_securityBaselineFilePath",
  "_endpointPrivilegeManagementFilePath",
  "_maintenanceWindowFilePath",
  "_windowsUpdateFilePath",
  "_cloudPkiFilePath",
  "_cloudPkiFolder",
  "_cloudPkiKind",
  "_cloudPkiCertSource",
  "detectionScriptContent",
  "installScriptContent",
  "uninstallScriptContent",
]);

function formatHighlightLabel(key: string): string {
  if (key === "@odata.type") {
    return "OData type";
  }

  const label = key
    .replace(/^@/, "")
    .replace(/^_+/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatHighlightValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  if (value && typeof value === "object") {
    const count = Object.keys(value).length;
    return `${count} field${count === 1 ? "" : "s"}`;
  }
  return "Available";
}

/** Build up to 8 human-readable highlights from a template payload. */
export function buildPayloadHighlights(payload: unknown): TemplatePayloadHighlight[] {
  if (!payload || typeof payload !== "object") {
    return [];
  }

  const record = payload as Record<string, unknown>;
  const highlights: TemplatePayloadHighlight[] = [];

  for (const key of PREFERRED_HIGHLIGHT_KEYS) {
    const value = record[key];
    if (value === undefined || IGNORED_HIGHLIGHT_KEYS.has(key)) continue;
    highlights.push({
      label: formatHighlightLabel(key),
      value: formatHighlightValue(value),
    });
  }

  for (const [key, value] of Object.entries(record)) {
    if (
      highlights.length >= 8 ||
      IGNORED_HIGHLIGHT_KEYS.has(key) ||
      PREFERRED_HIGHLIGHT_KEY_SET.has(key) ||
      value === undefined ||
      value === null
    ) {
      continue;
    }

    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      Array.isArray(value)
    ) {
      highlights.push({
        label: formatHighlightLabel(key),
        value: formatHighlightValue(value),
      });
    }
  }

  return highlights.slice(0, 8);
}

/** Extract all present Win32 PowerShell scripts from a template payload. */
export function getWin32Scripts(payload: unknown): Win32ScriptEntry[] {
  if (!payload || typeof payload !== "object") {
    return [];
  }

  const record = payload as Record<string, unknown>;
  return WIN32_SCRIPTS.flatMap(({ key, title }) => {
    const content = record[key];
    return typeof content === "string" ? [{ key, title, content }] : [];
  });
}

/** True when the template matches a free-text catalog search query. */
export function matchesTemplateSearch(item: TemplateDocumentationItem, query: string): boolean {
  const haystack = [
    item.displayName,
    item.description,
    item.searchDescription,
    item.subcategory,
    item.platform,
    item.itemType,
    item.sourcePath,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return haystack.includes(query.toLowerCase());
}

/** Show the subcategory badge only when it adds a label not already shown by itemType or platform. */
export function showSubcategoryBadge(item: TemplateDocumentationItem): boolean {
  const subcategory = item.subcategory?.toLowerCase();
  return Boolean(
    subcategory &&
      subcategory !== item.itemType.toLowerCase() &&
      subcategory !== item.platform?.toLowerCase()
  );
}
