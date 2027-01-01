import oibManifest from "@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json";
import {
  fetchAppleUpdatePolicies,
  fetchAppProtectionPolicies,
  fetchBaselinePolicyByManifestFile,
  fetchCISBaselineManifest,
  fetchCISBaselinePolicyByManifestFile,
  fetchCompliancePolicies,
  fetchConditionalAccessPolicies,
  fetchDynamicGroups,
  fetchEnrollmentProfiles,
  fetchEndpointPrivilegeManagementPolicies,
  fetchSecurityBaselinePolicies,
  fetchFilters,
  fetchMaintenanceWindowPolicies,
  fetchNotificationTemplates,
  fetchOIBManifest,
  fetchRemediationTemplates,
  fetchWindowsUpdatePolicies,
  fetchCloudPkiTemplates,
  fetchStaticGroups,
  CISBaselineManifestFile,
  OIBManifestFile,
} from "@/lib/templates/loader";
import { IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";
import { WINDOWS_QUALITY_UPDATE_POLICY_TYPE } from "@/lib/templates/windowsUpdateTypes";
import {
  appendHelpNote,
  APPLE_UPDATE_PREREQUISITE_NOTE,
  CLOUD_PKI_LICENSE_NOTE,
  ESP_HELP_URL,
  ESP_USERLESS_DEVICE_NOTE,
  isEspEnrollmentProfile,
  isMdeSecurityBaseline,
  isOibPolicyOverlappingMdeBaseline,
  MDE_BASELINE_ASSIGNMENT_WARNING,
  MDE_BASELINE_HELP_URL,
  PROJECT_README_BASE,
  WINDOWS_UPDATE_LICENSE_NOTE,
} from "@/templates/assignmentHelp";
import { getWin32AppTemplates } from "@/templates/win32Apps";
import type { Win32AppTemplate } from "@/templates/win32Apps";
import { TASK_CATEGORIES, type TaskCategory } from "@/types/hydration";

export interface TemplateDocumentationCategorySummary {
  id: TaskCategory;
  label: string;
  description: string;
  helpUrl?: string;
  count: number;
}

type InlinePayloadSource = {
  kind: "inline";
  payload: unknown;
};

type OIBPayloadSource = {
  kind: "oib";
  file: OIBManifestFile;
};

type CISPayloadSource = {
  kind: "cis";
  file: CISBaselineManifestFile;
};

type Win32PayloadSource = {
  kind: "win32";
  template: Win32AppTemplate;
};

export type TemplateDocumentationPayloadSource =
  | InlinePayloadSource
  | OIBPayloadSource
  | CISPayloadSource
  | Win32PayloadSource;

export interface TemplateDocumentationItem {
  id: string;
  /** URL-safe, unique id of the detail page at /templates/{slug}. */
  slug: string;
  category: TaskCategory;
  categoryLabel: string;
  displayName: string;
  description: string;
  /** Original description retained for catalog search when the display text is shortened. */
  searchDescription?: string | undefined;
  helpUrl?: string | undefined;
  /** Category README link shown on the template detail page. */
  readmeHelpUrl?: string | undefined;
  subcategory?: string | undefined;
  platform?: TemplatePlatform | undefined;
  itemType: string;
  sourcePath?: string | undefined;
  payloadSource: TemplateDocumentationPayloadSource;
}

/** A catalog item before the catalog assigns its unique slug. */
type TemplateDocumentationItemDraft = Omit<TemplateDocumentationItem, "slug">;

export interface TemplateDocumentationCatalog {
  items: TemplateDocumentationItem[];
  categories: TemplateDocumentationCategorySummary[];
  totalCount: number;
}

export const TEMPLATE_DOCUMENTATION_CATEGORY_ORDER = TASK_CATEGORIES;

const CATEGORY_METADATA: Record<
  TaskCategory,
  { label: string; description: string; helpUrl?: string }
> = {
  groups: {
    label: "Groups",
    description: "Dynamic and static Entra groups used for targeting and organization.",
  },
  filters: {
    label: "Device Filters",
    description: "Assignment filters that narrow policy scope by platform or device characteristics.",
  },
  compliance: {
    label: "Compliance Policies",
    description: "Device compliance templates that evaluate platform-specific security posture.",
  },
  appProtection: {
    label: "App Protection",
    description: "Mobile application management templates for Android and iOS/iPadOS.",
  },
  win32Apps: {
    label: "Win32 Apps",
    description: "Packaged Windows applications for Intune, including opt-in WinGet catalog apps.",
    helpUrl: `${PROJECT_README_BASE}#win32-apps-and-winget-bootstrap`,
  },
  conditionalAccess: {
    label: "Conditional Access",
    description: "Conditional Access starter policies, imported in a disabled state.",
  },
  enrollment: {
    label: "Enrollment",
    description: "Enrollment profiles for Autopilot, ESP, device preparation, and Apple ADE (userless devices can stall on the default ESP).",
    helpUrl: ESP_HELP_URL,
  },
  notification: {
    label: "Notifications",
    description: "Compliance notification message templates, imported unattached so you can review the text before assigning them.",
  },
  baseline: {
    label: "OpenIntuneBaseline",
    description: `OpenIntuneBaseline v${oibManifest.windowsVersion} policies for Windows, macOS, iOS/iPadOS, BYOD, and Windows 365 (avoid overlapping Defender assignments).`,
    helpUrl: MDE_BASELINE_HELP_URL,
  },
  cisBaseline: {
    label: "CIS Baselines",
    description: "CIS benchmark payloads indexed from the local CIS manifest.",
  },
  appleUpdates: {
    label: "Apple Software Updates",
    description: "Declarative device management software update enforcement for macOS and iOS/iPadOS.",
    helpUrl: `${PROJECT_README_BASE}#apple-software-updates`,
  },
  remediations: {
    label: "Windows Remediations",
    description: "Unassigned Windows detection and remediation script packages.",
    helpUrl: `${PROJECT_README_BASE}#windows-remediations`,
  },
  securityBaselines: {
    label: "Microsoft Security Baselines",
    description:
      "Unassigned Microsoft 365 Apps and Defender for Endpoint security baselines with Microsoft default values.",
    helpUrl: MDE_BASELINE_HELP_URL,
  },
  endpointPrivilegeManagement: {
    label: "Endpoint Privilege Management",
    description: "Unassigned Endpoint Privilege Management elevation settings and rules.",
    helpUrl: `${PROJECT_README_BASE}#endpoint-privilege-management`,
  },
  maintenanceWindows: {
    label: "Windows Maintenance Windows",
    description: "Windows update maintenance window policies for OS and driver updates.",
    helpUrl: `${PROJECT_README_BASE}#windows-update-maintenance-windows`,
  },
  windowsUpdates: {
    label: "Windows Updates",
    description: "Unassigned Windows feature update and quality update policies.",
    helpUrl: `${PROJECT_README_BASE}#windows-feature-and-quality-updates`,
  },
  cloudPki: {
    label: "Cloud PKI Certificates",
    description: "Microsoft Cloud PKI certification authorities and SCEP certificate profiles.",
    helpUrl: `${PROJECT_README_BASE}#cloud-pki-cas-and-scep-certificate-profiles`,
  },
};

/**
 * Canonical platform labels for the /templates Platform filter, in display
 * order. Every catalog item has one of these values or no platform.
 */
export const TEMPLATE_PLATFORMS = [
  "Windows",
  "macOS",
  "iOS/iPadOS",
  "Android",
  "Linux",
  "Identity",
] as const;

export type TemplatePlatform = (typeof TEMPLATE_PLATFORMS)[number];

/** Graph device filter platform values mapped to canonical labels. */
const FILTER_PLATFORM_LABELS: Record<string, TemplatePlatform> = {
  android: "Android",
  androidForWork: "Android",
  iOS: "iOS/iPadOS",
  macOS: "macOS",
  windows10AndLater: "Windows",
};

/**
 * OIB manifest platform folders mapped to canonical labels. BYOD holds
 * Android and iOS app protection, so its platform comes from the file name.
 */
const OIB_PLATFORM_LABELS: Record<string, TemplatePlatform> = {
  WINDOWS: "Windows",
  MACOS: "macOS",
  IOS: "iOS/iPadOS",
  WINDOWS365: "Windows",
};

/** Settings Catalog `platforms` values of the Apple software update templates. */
const APPLE_UPDATE_PLATFORM_LABELS: Record<string, TemplatePlatform> = {
  macOS: "macOS",
  iOS: "iOS/iPadOS",
};

/** Platform folder names of the Cloud PKI templates mapped to canonical labels. */
const CLOUD_PKI_FOLDER_PLATFORM_LABELS: Record<string, TemplatePlatform> = {
  Windows: "Windows",
  macOS: "macOS",
  iOS: "iOS/iPadOS",
  Android: "Android",
};

const CLOUD_PKI_KIND_LABELS: Record<string, string> = {
  RootCA: "Cloud PKI Root CA",
  IssuingCA: "Cloud PKI Issuing CA",
  TrustedRoot: "Trusted Certificate Profile",
  Scep: "SCEP Certificate Profile",
};

function inlinePayloadSource(payload: unknown): InlinePayloadSource {
  return {
    kind: "inline",
    payload,
  };
}

function oibPayloadSource(file: OIBManifestFile): OIBPayloadSource {
  return {
    kind: "oib",
    file,
  };
}

function cisPayloadSource(file: CISBaselineManifestFile): CISPayloadSource {
  return {
    kind: "cis",
    file,
  };
}

function win32PayloadSource(template: Win32AppTemplate): Win32PayloadSource {
  return {
    kind: "win32",
    template,
  };
}

async function fetchScriptContent(url: string, label: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Unable to load the ${label} from ${url}: ${response.status} ${response.statusText}`
    );
  }

  return response.text();
}

function createItemId(category: TaskCategory, seed: string): string {
  return `${category}:${seed}`;
}

function sortItems(items: TemplateDocumentationItemDraft[]): TemplateDocumentationItemDraft[] {
  return items.toSorted((left, right) => {
    const categoryDiff =
      TEMPLATE_DOCUMENTATION_CATEGORY_ORDER.indexOf(left.category) -
      TEMPLATE_DOCUMENTATION_CATEGORY_ORDER.indexOf(right.category);
    if (categoryDiff !== 0) {
      return categoryDiff;
    }

    return left.displayName.localeCompare(right.displayName);
  });
}

function getCategorySummary(
  category: TaskCategory,
  items: TemplateDocumentationItem[]
): TemplateDocumentationCategorySummary {
  const { label, description, helpUrl } = CATEGORY_METADATA[category];
  return {
    id: category,
    label,
    description,
    ...(helpUrl !== undefined ? { helpUrl } : {}),
    count: items.length,
  };
}

function detectPlatform(value: string): TemplatePlatform | undefined {
  const normalized = value.toLowerCase();

  if (
    normalized.includes("iphone") ||
    normalized.includes("ipad") ||
    normalized.includes("ios")
  ) {
    return "iOS/iPadOS";
  }

  if (normalized.includes("android")) {
    return "Android";
  }

  if (normalized.includes("macos") || normalized.includes(" mac ")) {
    return "macOS";
  }

  if (
    normalized.includes("windows") ||
    normalized.includes("win10") ||
    normalized.includes("win11") ||
    normalized.includes("cloud pc")
  ) {
    return "Windows";
  }

  if (normalized.includes("linux")) {
    return "Linux";
  }

  if (
    normalized.includes("admin") ||
    normalized.includes("authentication") ||
    normalized.includes("sign-in") ||
    normalized.includes("guest")
  ) {
    return "Identity";
  }

  return undefined;
}

function pickPlatform(
  ...values: Array<string | undefined>
): TemplatePlatform | undefined {
  const detected =
    values
      .map((value) => (value ? detectPlatform(value) : undefined))
      .find(Boolean) ?? undefined;

  return detected;
}

function formatGraphType(value: string | undefined): string {
  if (!value) {
    return "Template";
  }

  return value
    .replace("#microsoft.graph.", "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .trim();
}

function normalizeDescription(
  description: string | undefined,
  fallback: string
): string {
  const trimmed = description?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

function enrollmentItemDescription(profile: Record<string, unknown>): string {
  return normalizeDescription(
    profile.description as string | undefined,
    "Enrollment profile imported by Intune Hydration Kit."
  );
}

function securityBaselineItemDescription(policy: {
  description?: string;
  name: string;
  _securityBaselineFilePath: string;
}): string {
  return normalizeDescription(
    policy.description,
    "Microsoft security baseline imported by Intune Hydration Kit."
  );
}

const LONG_DESCRIPTION_LENGTH = 180;

function categoryDetailNote(item: TemplateDocumentationItem): string | undefined {
  if (item.category === "appleUpdates") return APPLE_UPDATE_PREREQUISITE_NOTE;
  if (item.category === "cloudPki") return CLOUD_PKI_LICENSE_NOTE;
  if (item.category === "windowsUpdates") return WINDOWS_UPDATE_LICENSE_NOTE;
  return undefined;
}

/** Shorten the catalog display only; template payloads keep their original descriptions. */
function shortenCatalogItem(item: TemplateDocumentationItem): TemplateDocumentationItem {
  const summarized = summarizeCatalogItem(item);
  let searchDescription = item.description;
  if (item.helpUrl === ESP_HELP_URL) {
    searchDescription = appendHelpNote(searchDescription, ESP_USERLESS_DEVICE_NOTE);
  } else if (item.helpUrl === MDE_BASELINE_HELP_URL) {
    searchDescription = appendHelpNote(searchDescription, MDE_BASELINE_ASSIGNMENT_WARNING);
  }
  const detailNote = categoryDetailNote(item);
  if (detailNote) searchDescription = appendHelpNote(searchDescription, detailNote);

  const descriptionChanged = summarized.description !== item.description;
  // These category links cover only a subset of the category's templates.
  const readmeHelpUrl =
    item.category === "enrollment" || item.category === "baseline"
      ? item.helpUrl
      : CATEGORY_METADATA[item.category].helpUrl;
  const nextHelpUrl =
    descriptionChanged || item.helpUrl ? getTemplatePath(item) : summarized.helpUrl;
  const nextSearchDescription =
    searchDescription !== summarized.description ? searchDescription : undefined;
  const result: TemplateDocumentationItem = {
    ...summarized,
    ...(nextHelpUrl !== undefined ? { helpUrl: nextHelpUrl } : {}),
    ...(readmeHelpUrl !== undefined ? { readmeHelpUrl } : {}),
  };
  if (nextSearchDescription !== undefined) {
    result.searchDescription = nextSearchDescription;
  } else {
    delete result.searchDescription;
  }
  return result;
}

function summarizeCatalogItem(item: TemplateDocumentationItem): TemplateDocumentationItem {
  if (item.helpUrl === ESP_HELP_URL) {
    return {
      ...item,
      description: "Default Enrollment Status Page for Windows devices, which can stall on userless devices.",
    };
  }
  if (item.helpUrl === MDE_BASELINE_HELP_URL) {
    return {
      ...item,
      description:
        item.category === "securityBaselines"
          ? "Microsoft Defender for Endpoint security baseline that must not share devices with overlapping OpenIntuneBaseline policies."
          : "OpenIntuneBaseline policy that must not share devices with the Microsoft Defender for Endpoint security baseline.",
    };
  }

  const text = item.description
    .replace(/\s*(?:-\s*)?Imported by Intune Hydration Kit\.?\s*$/, "")
    .trim();
  if (text.length <= LONG_DESCRIPTION_LENGTH) return item;

  const sentences = text.split(/(?<=[.!?])\s+/);
  let short = sentences[0] ?? text;
  if (item.category === "appProtection") {
    if (item.displayName.includes("High Data Protection")) {
      short = "Protects work or school app data for users who handle highly sensitive information.";
    } else if (item.displayName.includes("Basic Data Protection")) {
      short = "Protects work or school app data with a PIN and encryption, and supports selective wipe.";
    } else {
      short = "Protects work or school app data against data leakage.";
    }
  } else if (item.category === "win32Apps" && text.startsWith("Autopilot Branding by Michael Niehaus")) {
    short = "Cleans up consumer apps and browser defaults during Windows Autopilot.";
  } else if (item.category === "appleUpdates" && sentences.length > 1) {
    short = text.includes("one OS version")
      ? "Enforces one Apple OS version by a deadline, which you set before import."
      : (sentences[1] ?? short);
  } else if (
    item.category === "endpointPrivilegeManagement" &&
    text.startsWith("Endpoint Privilege Management elevation settings.")
  ) {
    short = "Denies elevation requests for files that do not match an elevation rule.";
  } else if (
    item.category === "windowsUpdates" &&
    text.startsWith("Windows quality update policy with hotpatch on:")
  ) {
    short = "Installs Windows hotpatch updates on eligible devices, without restarts between quarterly baseline updates.";
  }
  if (short.length > LONG_DESCRIPTION_LENGTH) {
    short = item.categoryLabel + " template with additional settings in the linked details.";
  }
  if (!/[.!?]$/.test(short)) short += ".";
  return { ...item, description: short };
}

export async function loadTemplateDocumentationCatalog(): Promise<TemplateDocumentationCatalog> {
  const [
    dynamicGroups,
    staticGroups,
    filters,
    compliancePolicies,
    conditionalAccessPolicies,
    appProtectionPolicies,
    enrollmentProfiles,
    notificationTemplates,
    oibManifest,
    cisManifest,
    appleUpdatePolicies,
    remediationTemplates,
    securityBaselinePolicies,
    endpointPrivilegeManagementPolicies,
    maintenanceWindowPolicies,
    windowsUpdatePolicies,
    cloudPkiTemplates,
  ] = await Promise.all([
    fetchDynamicGroups(),
    fetchStaticGroups(),
    fetchFilters(),
    fetchCompliancePolicies(),
    fetchConditionalAccessPolicies(),
    fetchAppProtectionPolicies(),
    fetchEnrollmentProfiles(),
    fetchNotificationTemplates(),
    fetchOIBManifest(),
    fetchCISBaselineManifest(),
    fetchAppleUpdatePolicies(),
    fetchRemediationTemplates(),
    fetchSecurityBaselinePolicies(),
    fetchEndpointPrivilegeManagementPolicies(),
    fetchMaintenanceWindowPolicies(),
    fetchWindowsUpdatePolicies(),
    fetchCloudPkiTemplates(),
  ]);

  const oibSourceLabels: Record<string, string> = Object.fromEntries(
    (oibManifest?.platforms ?? []).map((platform) => [platform.id, platform.name])
  );

  const groupItems: TemplateDocumentationItemDraft[] = [
    ...dynamicGroups.map((group) => ({
      id: createItemId("groups", group.displayName),
      category: "groups" as const,
      categoryLabel: CATEGORY_METADATA.groups.label,
      displayName: group.displayName,
      description: normalizeDescription(
        group.description,
        "Dynamic Entra group imported by Intune Hydration Kit."
      ),
      subcategory: "Dynamic Group",
      platform: pickPlatform(group.displayName, group.description, group.membershipRule),
      itemType: "Dynamic Group",
      payloadSource: inlinePayloadSource(group),
    })),
    ...staticGroups.map((group) => ({
      id: createItemId("groups", group.displayName),
      category: "groups" as const,
      categoryLabel: CATEGORY_METADATA.groups.label,
      displayName: group.displayName,
      description: normalizeDescription(
        group.description,
        "Assigned Entra group imported by Intune Hydration Kit."
      ),
      subcategory: "Assigned Group",
      platform: pickPlatform(group.displayName, group.description),
      itemType: "Assigned Group",
      payloadSource: inlinePayloadSource(group),
    })),
  ];

  const filterItems: TemplateDocumentationItemDraft[] = filters.map((filter) => ({
    id: createItemId("filters", filter.displayName),
    category: "filters",
    categoryLabel: CATEGORY_METADATA.filters.label,
    displayName: filter.displayName,
    description: normalizeDescription(
      filter.description,
      "Device assignment filter imported by Intune Hydration Kit."
    ),
    platform:
      FILTER_PLATFORM_LABELS[filter.platform] ??
      pickPlatform(filter.platform, filter.displayName),
    itemType: "Assignment Filter",
    payloadSource: inlinePayloadSource(filter),
  }));

  const complianceItems: TemplateDocumentationItemDraft[] = compliancePolicies.map((policy) => ({
    id: createItemId("compliance", policy.displayName),
    category: "compliance",
    categoryLabel: CATEGORY_METADATA.compliance.label,
    displayName: policy.displayName,
    description: normalizeDescription(
      policy.description,
      "Compliance policy imported by Intune Hydration Kit."
    ),
    platform: pickPlatform(policy.displayName, policy.description, policy["@odata.type"]),
    itemType: formatGraphType(policy["@odata.type"]),
    payloadSource: inlinePayloadSource(policy),
  }));

  const conditionalAccessItems: TemplateDocumentationItemDraft[] =
    conditionalAccessPolicies.map((policy) => ({
      id: createItemId("conditionalAccess", policy.displayName),
      category: "conditionalAccess",
      categoryLabel: CATEGORY_METADATA.conditionalAccess.label,
      displayName: policy.displayName,
      description:
        "Conditional Access starter policy. Imported disabled so you can review before enabling.",
      platform: pickPlatform(policy.displayName),
      itemType: "Conditional Access Policy",
      subcategory: "Disabled on import",
      payloadSource: inlinePayloadSource(policy),
    }));

  const appProtectionItems: TemplateDocumentationItemDraft[] =
    appProtectionPolicies.map((policy) => ({
      id: createItemId("appProtection", policy.displayName),
      category: "appProtection",
      categoryLabel: CATEGORY_METADATA.appProtection.label,
      displayName: policy.displayName,
      description: normalizeDescription(
        policy.description,
        "App protection policy imported by Intune Hydration Kit."
      ),
      platform: pickPlatform(policy.displayName, policy.description, policy["@odata.type"]),
      itemType: formatGraphType(policy["@odata.type"]),
      payloadSource: inlinePayloadSource(policy),
    }));

  const enrollmentItems: TemplateDocumentationItemDraft[] = (
    enrollmentProfiles as Array<Record<string, unknown>>
  ).map((profile) => {
    const displayName =
      (profile.displayName as string | undefined) ??
      (profile.name as string | undefined) ??
      "Unnamed Enrollment Profile";

    return {
      id: createItemId("enrollment", displayName),
      category: "enrollment" as const,
      categoryLabel: CATEGORY_METADATA.enrollment.label,
      displayName,
      description: enrollmentItemDescription(profile),
      helpUrl: isEspEnrollmentProfile(profile) ? ESP_HELP_URL : undefined,
      platform: pickPlatform(displayName, profile["@odata.type"] as string | undefined) ?? "Windows",
      itemType: formatGraphType(profile["@odata.type"] as string | undefined) || "Enrollment Profile",
      payloadSource: inlinePayloadSource(profile),
    };
  });

  const notificationItems: TemplateDocumentationItemDraft[] = (
    notificationTemplates as Array<Record<string, unknown>>
  ).map((template) => {
    const displayName =
      (template.displayName as string | undefined) ?? "Notification Template";

    return {
      id: createItemId("notification", displayName),
      category: "notification" as const,
      categoryLabel: CATEGORY_METADATA.notification.label,
      displayName,
      description: "Compliance notification template bundled with the web app.",
      itemType: "Notification Template",
      payloadSource: inlinePayloadSource(template),
    };
  });

  const win32AppItems: TemplateDocumentationItemDraft[] = getWin32AppTemplates().map((app) => ({
    id: createItemId("win32Apps", app.id),
    category: "win32Apps",
    categoryLabel: CATEGORY_METADATA.win32Apps.label,
    displayName: app.displayName,
    description: normalizeDescription(
      app.description,
      "Packaged Windows application imported by Intune Hydration Kit."
    ),
    subcategory: app.catalogSubcategory ?? "WinGet Package",
    platform: "Windows",
    itemType: "Windows app (Win32)",
    sourcePath: app.packageUrl,
    payloadSource: win32PayloadSource(app),
  }));

  const baselineItems: TemplateDocumentationItemDraft[] = (oibManifest?.files ?? []).map((file) => {
    const description = `${file.policyType} template from the bundled OpenIntuneBaseline catalog.`;
    return {
      id: createItemId("baseline", file.path),
      category: "baseline",
      categoryLabel: CATEGORY_METADATA.baseline.label,
      displayName: file.displayName,
      description,
      helpUrl: isOibPolicyOverlappingMdeBaseline(`${file.path} ${file.displayName}`, file.platform)
        ? MDE_BASELINE_HELP_URL
        : undefined,
      subcategory: oibSourceLabels[file.platform] ?? file.platform,
      platform:
        OIB_PLATFORM_LABELS[file.platform] ?? pickPlatform(file.displayName),
      itemType: file.policyType,
      sourcePath: file.path,
      payloadSource: oibPayloadSource(file),
    };
  });

  const cisCategoryDescriptions = new Map(
    (cisManifest?.categories ?? []).map((category) => [
      category.folder,
      category.description,
    ])
  );

  const cisItems: TemplateDocumentationItemDraft[] = (cisManifest?.files ?? []).map((file) => ({
    id: createItemId("cisBaseline", file.path),
    category: "cisBaseline",
    categoryLabel: CATEGORY_METADATA.cisBaseline.label,
    displayName: file.displayName,
    description:
      cisCategoryDescriptions.get(file.category) ??
      `${file.subcategory} benchmark template from the bundled CIS catalog.`,
    subcategory: file.subcategory,
    platform: pickPlatform(file.category, file.subcategory, file.displayName),
    itemType: "CIS Benchmark Policy",
    sourcePath: file.path,
    payloadSource: cisPayloadSource(file),
  }));

  const appleUpdateItems: TemplateDocumentationItemDraft[] = appleUpdatePolicies.map((policy) => ({
    id: createItemId("appleUpdates", policy._appleUpdateFilePath),
    category: "appleUpdates",
    categoryLabel: CATEGORY_METADATA.appleUpdates.label,
    displayName: policy.name,
    description: normalizeDescription(
      policy.description,
      "Apple software update policy imported by Intune Hydration Kit."
    ),
    platform: APPLE_UPDATE_PLATFORM_LABELS[policy.platforms] ?? pickPlatform(policy.name),
    itemType: "Settings Catalog",
    sourcePath: policy._appleUpdateFilePath,
    payloadSource: inlinePayloadSource(policy),
  }));

  const remediationItems: TemplateDocumentationItemDraft[] = remediationTemplates.map((template) => ({
    id: createItemId("remediations", template._remediationFilePath),
    category: "remediations",
    categoryLabel: CATEGORY_METADATA.remediations.label,
    displayName: template.displayName,
    description: normalizeDescription(
      template.description,
      "Windows remediation script package imported by Intune Hydration Kit."
    ),
    platform: "Windows",
    itemType: "Remediation",
    sourcePath: template._remediationFilePath,
    payloadSource: inlinePayloadSource(template),
  }));

  const securityBaselineItems: TemplateDocumentationItemDraft[] = securityBaselinePolicies.map((policy) => ({
    id: createItemId("securityBaselines", policy._securityBaselineFilePath),
    category: "securityBaselines",
    categoryLabel: CATEGORY_METADATA.securityBaselines.label,
    displayName: policy.name,
    description: securityBaselineItemDescription(policy),
    helpUrl: isMdeSecurityBaseline(`${policy._securityBaselineFilePath} ${policy.name}`)
      ? MDE_BASELINE_HELP_URL
      : undefined,
    platform: "Windows",
    itemType: "Settings Catalog",
    sourcePath: policy._securityBaselineFilePath,
    payloadSource: inlinePayloadSource(policy),
  }));

  const endpointPrivilegeManagementItems: TemplateDocumentationItemDraft[] =
    endpointPrivilegeManagementPolicies.map((policy) => ({
      id: createItemId("endpointPrivilegeManagement", policy._endpointPrivilegeManagementFilePath),
      category: "endpointPrivilegeManagement",
      categoryLabel: CATEGORY_METADATA.endpointPrivilegeManagement.label,
      displayName: policy.name,
      description: normalizeDescription(
        policy.description,
        "Windows Endpoint Privilege Management policy imported by Intune Hydration Kit."
      ),
      platform: "Windows",
      itemType: "Settings Catalog",
      sourcePath: policy._endpointPrivilegeManagementFilePath,
      payloadSource: inlinePayloadSource(policy),
    }));

  const maintenanceWindowItems: TemplateDocumentationItemDraft[] = maintenanceWindowPolicies.map((policy) => ({
    id: createItemId("maintenanceWindows", policy._maintenanceWindowFilePath),
    category: "maintenanceWindows",
    categoryLabel: CATEGORY_METADATA.maintenanceWindows.label,
    displayName: policy.name,
    description: normalizeDescription(
      policy.description,
      "Windows update maintenance window policy imported by Intune Hydration Kit."
    ),
    platform: "Windows",
    itemType: "Settings Catalog",
    sourcePath: policy._maintenanceWindowFilePath,
    payloadSource: inlinePayloadSource(policy),
  }));

  const windowsUpdateItems: TemplateDocumentationItemDraft[] = windowsUpdatePolicies.map((policy) => ({
    id: createItemId("windowsUpdates", policy._windowsUpdateFilePath),
    category: "windowsUpdates",
    categoryLabel: CATEGORY_METADATA.windowsUpdates.label,
    displayName: policy.displayName,
    description: normalizeDescription(
      policy.description,
      policy["@odata.type"] === WINDOWS_QUALITY_UPDATE_POLICY_TYPE
        ? "Windows quality update policy imported by Intune Hydration Kit."
        : "Windows feature update policy imported by Intune Hydration Kit."
    ),
    platform: "Windows",
    itemType: policy["@odata.type"] === WINDOWS_QUALITY_UPDATE_POLICY_TYPE ? "Quality Update" : "Feature Update",
    sourcePath: policy._windowsUpdateFilePath,
    payloadSource: inlinePayloadSource(policy),
  }));

  const cloudPkiItems: TemplateDocumentationItemDraft[] = cloudPkiTemplates.map((template) => ({
    id: createItemId("cloudPki", template._cloudPkiFilePath),
    category: "cloudPki",
    categoryLabel: CATEGORY_METADATA.cloudPki.label,
    displayName: template.displayName,
    description: normalizeDescription(
      template.description,
      "Cloud PKI certificate template imported by Intune Hydration Kit."
    ),
    platform: CLOUD_PKI_FOLDER_PLATFORM_LABELS[template._cloudPkiFolder],
    itemType: CLOUD_PKI_KIND_LABELS[template._cloudPkiKind] ?? "Cloud PKI Certificate",
    sourcePath: template._cloudPkiFilePath,
    payloadSource: inlinePayloadSource(template),
  }));

  const items = assignTemplateSlugs(sortItems([
    ...groupItems,
    ...filterItems,
    ...complianceItems,
    ...appProtectionItems,
    ...win32AppItems,
    ...conditionalAccessItems,
    ...enrollmentItems,
    ...notificationItems,
    ...baselineItems,
    ...cisItems,
    ...appleUpdateItems,
    ...remediationItems,
    ...securityBaselineItems,
    ...endpointPrivilegeManagementItems,
    ...maintenanceWindowItems,
    ...windowsUpdateItems,
    ...cloudPkiItems,
  ])).map(shortenCatalogItem);

  const categories = TEMPLATE_DOCUMENTATION_CATEGORY_ORDER.map((category) =>
    getCategorySummary(
      category,
      items.filter((item) => item.category === category)
    )
  );

  return {
    items,
    categories,
    totalCount: items.length,
  };
}

export async function loadTemplateDocumentationPayload(
  item: TemplateDocumentationItem
): Promise<unknown | null> {
  switch (item.payloadSource.kind) {
    case "inline":
      return item.payloadSource.payload;
    case "oib":
      return fetchBaselinePolicyByManifestFile(item.payloadSource.file);
    case "cis":
      return fetchCISBaselinePolicyByManifestFile(item.payloadSource.file);
    case "win32": {
      const template = item.payloadSource.template;
      // A WinGet catalog app has no committed scripts: its scripts are generated (latest version).
      if (!template.detectionScriptUrl || !template.installScriptUrl) {
        if (!template.winget) {
          throw new Error(`${template.displayName} has no scripts.`);
        }
        // Loaded on demand: the script text is large and only this payload needs it.
        const { getWinGetScripts } = await import("@/lib/win32/wingetScripts");
        const scripts = getWinGetScripts(template.winget);
        return {
          ...template,
          detectionScriptContent: scripts.detection,
          installScriptContent: scripts.install,
          uninstallScriptContent: scripts.uninstall,
        };
      }
      const [
        detectionScriptContent,
        installScriptContent,
        uninstallScriptContent,
      ] = await Promise.all([
        fetchScriptContent(template.detectionScriptUrl, "Win32 detection script"),
        fetchScriptContent(template.installScriptUrl, "Win32 install script"),
        template.uninstallScriptUrl
          ? fetchScriptContent(template.uninstallScriptUrl, "Win32 uninstall script")
          : Promise.resolve(template.uninstallCommandLine),
      ]);

      return {
        ...template,
        detectionScriptContent,
        installScriptContent,
        uninstallScriptContent,
      };
    }
    default:
      return null;
  }
}

function toSlugPart(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Returns the base slug for a catalog item. The slug comes from the item id
 * (category and display name or manifest path). It removes the "[IHD] " import
 * prefix and the ".json" extension, so the URL stays short and readable.
 */
export function getTemplateBaseSlug(item: Pick<TemplateDocumentationItem, "id" | "category">): string {
  const seed = item.id
    .slice(item.category.length + 1)
    .replace(IMPORT_PREFIX, "")
    .replace(/\.json$/i, "");
  const category = item.category.replace(/([a-z0-9])([A-Z])/g, "$1-$2");

  return `${toSlugPart(category)}--${toSlugPart(seed)}`;
}

/** Returns a short, stable hash of a value (32-bit FNV-1a in base 36). */
function hashSlugSeed(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(36);
}

/**
 * Gives each item its detail page slug. Items that share a base slug (for
 * example, file names that differ only in spaces) all get a hash of their id
 * added, so no item depends on the order of the others.
 */
function assignTemplateSlugs(items: TemplateDocumentationItemDraft[]): TemplateDocumentationItem[] {
  const withBaseSlugs = items.map((item) => ({ item, baseSlug: getTemplateBaseSlug(item) }));
  const counts = new Map<string, number>();
  withBaseSlugs.forEach(({ baseSlug }) => counts.set(baseSlug, (counts.get(baseSlug) ?? 0) + 1));

  return withBaseSlugs.map(({ item, baseSlug }) => {
    const slug =
      (counts.get(baseSlug) ?? 0) > 1 ? `${baseSlug}-${hashSlugSeed(item.id)}` : baseSlug;
    return { ...item, slug };
  });
}

/** Returns the catalog item that has the slug, or undefined. */
export function findTemplateBySlug(
  items: readonly TemplateDocumentationItem[],
  slug: string
): TemplateDocumentationItem | undefined {
  return items.find((item) => item.slug === slug);
}

/** Returns the site path of the detail page for a catalog item. */
export function getTemplatePath(item: Pick<TemplateDocumentationItem, "slug">): string {
  return `/templates/${item.slug}`;
}

/** Returns the origin of a catalog item: OpenIntuneBaseline, CIS, or the kit itself. */
export function getTemplateSourceLabel(item: Pick<TemplateDocumentationItem, "payloadSource">): string {
  switch (item.payloadSource.kind) {
    case "oib":
      return "OpenIntuneBaseline";
    case "cis":
      return "CIS Intune Benchmarks";
    case "inline":
    case "win32":
      return "Intune Hydration Kit";
  }
}

/** Returns the path of the bundled file in the repository, when the catalog knows it. */
export function getTemplateFilePath(
  item: Pick<TemplateDocumentationItem, "payloadSource" | "sourcePath">
): string | undefined {
  switch (item.payloadSource.kind) {
    case "oib":
      return `public/IntuneTemplates/OpenIntuneBaseline/${item.payloadSource.file.path}`;
    case "cis":
      return `public/CISIntuneBaselines/${item.payloadSource.file.path}`;
    case "win32":
      return `public${item.payloadSource.template.packageUrl}`;
    case "inline":
      return item.sourcePath;
  }
}

/** Returns the canonical platforms present in the list, in display order. */
export function getPlatformFilterOrder(
  platforms: ReadonlyArray<TemplatePlatform | undefined>
): TemplatePlatform[] {
  const present = new Set(platforms);
  return TEMPLATE_PLATFORMS.filter((platform) => present.has(platform));
}
