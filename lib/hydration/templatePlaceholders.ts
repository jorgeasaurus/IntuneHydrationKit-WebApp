const ORGANIZATION_ID_PLACEHOLDER_PATTERN = /%OrganizationId%/gi;
const ORGANIZATION_ID_LOWER = "%organizationid%";

const ANGLE_BRACKET_YOUR_PATTERN = /<YOUR[^<>]+>/i;
// Linear-time pattern (non-nested quantifier) matching PowerShell Get-HydrationTemplatePlaceholder.ps1
const UPPERCASE_YOUR_PATTERN = /^\s*YOUR(?:[ _-]?[A-Z0-9])+\s*$/;
const CAMEL_CASE_YOUR_PATTERN =
  /^\s*Your(?:Own)?[A-Z][A-Za-z0-9]*(?:ID|Id|Domain|Tenant|Realm|Site|Url|URL|Title|Text|Token|Password|Network|Ssid|SSID)\s*$/;
const REPLACE_TOKEN_PATTERN = /\bREPLACE_[A-Z0-9_]+\b/;
const FOLDER_PLACEHOLDER_PATTERN = /^\s*(FolderName|FolderID)\s*$/;

/**
 * Resolves tenant-specific `%OrganizationId%` placeholders in a baseline payload
 * (OpenIntuneBaseline or CIS Baseline) without mutating the cached source template.
 */
export function resolveOIBOrganizationId<T>(template: T, tenantId?: string): T {
  const replaceValue = (value: unknown): unknown => {
    if (typeof value === "string") {
      return tenantId
        ? value.replace(ORGANIZATION_ID_PLACEHOLDER_PATTERN, () => tenantId)
        : value;
    }

    if (Array.isArray(value)) {
      return value.map(replaceValue);
    }

    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, nestedValue]) => [key, replaceValue(nestedValue)])
      );
    }

    return value;
  };

  return replaceValue(template) as T;
}

function isUnfilledPlaceholderValue(value: string): boolean {
  if (!value.trim()) {
    return false;
  }

  if (ANGLE_BRACKET_YOUR_PATTERN.test(value)) {
    return true;
  }

  if (value.toLowerCase().includes(ORGANIZATION_ID_LOWER)) {
    return true;
  }

  if (UPPERCASE_YOUR_PATTERN.test(value)) {
    return true;
  }

  if (CAMEL_CASE_YOUR_PATTERN.test(value)) {
    return true;
  }

  if (REPLACE_TOKEN_PATTERN.test(value)) {
    return true;
  }

  if (FOLDER_PLACEHOLDER_PATTERN.test(value)) {
    return true;
  }

  return false;
}

function getRecordProperty(node: unknown, key: string): unknown {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return undefined;
  }
  return (node as Record<string, unknown>)[key];
}

/**
 * Detects unfilled placeholder values in a baseline policy template's setting nodes
 * (Settings Catalog simple/collection values, Group Policy presentation values, and
 * OMA-URI values) without inspecting prose fields such as description, displayName,
 * name, or Graph metadata/URIs.
 *
 * Parity port of PowerShell `Private/Baselines/Get-HydrationTemplatePlaceholder.ps1`.
 */
export function findTemplatePlaceholders(policyContent: unknown): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  const addIfMatched = (candidate: unknown): void => {
    if (typeof candidate !== "string") {
      return;
    }
    if (isUnfilledPlaceholderValue(candidate)) {
      const trimmed = candidate.trim();
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(trimmed);
      }
    }
  };

  const searchSettingNode = (node: unknown): void => {
    if (!node || typeof node !== "object") {
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        searchSettingNode(item);
      }
      return;
    }

    const simpleValue = getRecordProperty(node, "simpleSettingValue");
    if (simpleValue !== undefined) {
      addIfMatched(getRecordProperty(simpleValue, "value"));
    }

    const simpleCollection = getRecordProperty(node, "simpleSettingCollectionValue");
    if (Array.isArray(simpleCollection)) {
      for (const entry of simpleCollection) {
        addIfMatched(getRecordProperty(entry, "value"));
      }
    }

    const settingInstance = getRecordProperty(node, "settingInstance");
    if (settingInstance !== undefined) {
      searchSettingNode(settingInstance);
    }

    const choiceValue = getRecordProperty(node, "choiceSettingValue");
    if (choiceValue !== undefined) {
      const choiceChildren = getRecordProperty(choiceValue, "children");
      if (choiceChildren !== undefined) {
        searchSettingNode(choiceChildren);
      }
    }

    const choiceCollection = getRecordProperty(node, "choiceSettingCollectionValue");
    if (Array.isArray(choiceCollection)) {
      for (const entry of choiceCollection) {
        const entryChildren = getRecordProperty(entry, "children");
        if (entryChildren !== undefined) {
          searchSettingNode(entryChildren);
        }
      }
    }

    const groupValue = getRecordProperty(node, "groupSettingValue");
    if (groupValue !== undefined) {
      const groupChildren = getRecordProperty(groupValue, "children");
      if (groupChildren !== undefined) {
        searchSettingNode(groupChildren);
      }
    }

    const groupCollection = getRecordProperty(node, "groupSettingCollectionValue");
    if (Array.isArray(groupCollection)) {
      for (const entry of groupCollection) {
        const entryChildren = getRecordProperty(entry, "children");
        if (entryChildren !== undefined) {
          searchSettingNode(entryChildren);
        }
      }
    }

    const directChildren = getRecordProperty(node, "children");
    if (directChildren !== undefined) {
      searchSettingNode(directChildren);
    }
  };

  const settings = getRecordProperty(policyContent, "settings");
  if (settings !== undefined) {
    searchSettingNode(settings);
  }

  const definitionValues = getRecordProperty(policyContent, "definitionValues");
  if (definitionValues !== undefined) {
    const defList = Array.isArray(definitionValues) ? definitionValues : [definitionValues];
    for (const defVal of defList) {
      const presentationValues = getRecordProperty(defVal, "presentationValues");
      if (presentationValues === undefined) continue;
      const pvList = Array.isArray(presentationValues) ? presentationValues : [presentationValues];
      for (const pv of pvList) {
        if (!pv) continue;
        addIfMatched(getRecordProperty(pv, "value"));
        const pvValues = getRecordProperty(pv, "values");
        if (pvValues !== undefined) {
          const itemList = Array.isArray(pvValues) ? pvValues : [pvValues];
          for (const pvItem of itemList) {
            if (typeof pvItem === "string") {
              addIfMatched(pvItem);
            } else {
              addIfMatched(getRecordProperty(pvItem, "name"));
              addIfMatched(getRecordProperty(pvItem, "value"));
            }
          }
        }
      }
    }
  }

  const omaSettings = getRecordProperty(policyContent, "omaSettings");
  if (Array.isArray(omaSettings)) {
    for (const omaSetting of omaSettings) {
      addIfMatched(getRecordProperty(omaSetting, "value"));
    }
  }

  return found;
}

export function formatUnfilledPlaceholdersSkipReason(placeholders: readonly string[]): string {
  return `Requires customization: unfilled placeholder(s): ${placeholders.join(", ")}`;
}
