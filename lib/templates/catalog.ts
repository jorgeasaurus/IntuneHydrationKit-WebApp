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
  ESP_USERLESS_DEVICE_NOTE,
  isEspEnrollmentProfile,
  isMdeSecurityBaseline,
  isOibPolicyOverlappingMdeBaseline,
  MDE_BASELINE_ASSIGNMENT_WARNING,
} from "@/templates/assignmentHelp";
import { getWin32AppTemplates, NOT_OFFERED_WINGET_APPS } from "@/templates/win32Apps";
import type { Win32AppTemplate } from "@/templates/win32Apps";
import { TASK_CATEGORIES, type TaskCategory } from "@/types/hydration";

export interface TemplateDocumentationCategorySummary {
  id: TaskCategory;
  label: string;
  description: string;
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
  subcategory?: string;
  platform?: TemplatePlatform;
  itemType: string;
  sourcePath?: string;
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
  { label: string; description: string }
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
    description:
      "Packaged Windows applications that install through Intune. WinGet catalog apps are opt-in. " +
      `Not offered, because the newest catalog version has no machine-scope x64 installer: ${NOT_OFFERED_WINGET_APPS.map((app) => app.displayName).join(", ")}.`,
  },
  conditionalAccess: {
    label: "Conditional Access",
    description: "Conditional Access starter policies, imported in a disabled state.",
  },
  enrollment: {
    label: "Enrollment",
    description: `Autopilot, ESP, device preparation, and Apple ADE profiles used during onboarding. Apple ADE profiles need an Apple Business Manager enrollment token. ${ESP_USERLESS_DEVICE_NOTE}`,
  },
  notification: {
    label: "Notifications",
    description: "Compliance notification message templates, imported unattached so you can review the text before assigning them.",
  },
  baseline: {
    label: "OpenIntuneBaseline",
    description: `Baseline v${oibManifest.windowsVersion} includes Windows, macOS, iOS/iPadOS, BYOD, and Windows 365 policies. ${MDE_BASELINE_ASSIGNMENT_WARNING}`,
  },
  cisBaseline: {
    label: "CIS Baselines",
    description: "CIS benchmark payloads indexed from the local CIS manifest.",
  },
  appleUpdates: {
    label: "Apple Software Updates",
    description:
      "Declarative device management (DDM) software update enforcement for macOS and iOS/iPadOS. " +
      "Targeted version templates need a target OS version and deadline before import.",
  },
  remediations: {
    label: "Windows Remediations",
    description:
      "Detection and remediation script packages (device health scripts) for Windows, created unassigned. " +
      "Requires Windows Enterprise E3/E5, Education A3/A5, or VDA licensing.",
  },
  securityBaselines: {
    label: "Microsoft Security Baselines",
    description:
      "Unassigned Microsoft security baselines for Microsoft 365 Apps for Enterprise (Version 2512) and Microsoft Defender for Endpoint (Version 24H1) " +
      "with the Microsoft default values, linked to their baseline templates. " +
      "The Defender for Endpoint baseline requires Defender for Endpoint Plan 1 or Plan 2 or Defender for Business and is skipped without it. " +
      MDE_BASELINE_ASSIGNMENT_WARNING,
  },
  endpointPrivilegeManagement: {
    label: "Endpoint Privilege Management",
    description:
      "Windows Endpoint Privilege Management (EPM) elevation settings (deny unmanaged elevations by default) and a user-confirmed elevation rule template. " +
      "The elevation rule template keeps REPLACE_FILE_NAME and REPLACE_FILE_SHA256_HASH placeholders and is skipped until customized. " +
      "Requires the Endpoint Privilege Management add-on, Microsoft Intune Suite, or Microsoft 365 E5.",
  },
  maintenanceWindows: {
    label: "Windows Maintenance Windows",
    description:
      "Settings Catalog maintenance windows for Windows OS and driver updates. " +
      "Requires Intune Plan 1 and Windows 11, version 24H2 with KB5077181 (build 26100.7840) or later.",
  },
  windowsUpdates: {
    label: "Windows Updates",
    description:
      "Windows feature update policies that hold devices on a Windows 11 version until an administrator changes them, and Windows quality update policies (standard and hotpatch), created unassigned. " +
      "Hotpatch needs Windows 11 Enterprise 24H2 or later with virtualization-based security (VBS) running. " +
      "Requires a Windows Autopatch entitlement (Windows Enterprise E3/E5/F3, Education A3/A5, Windows VDA, Microsoft 365 Business Premium, Microsoft 365 E3/E5/F3/A3/A5, or Windows 365 Enterprise).",
  },
  cloudPki: {
    label: "Cloud PKI Certificates",
    description:
      "Microsoft Cloud PKI root and issuing certification authorities with unassigned trusted root, trusted issuing CA, and SCEP user certificate profiles for Windows, macOS, iOS/iPadOS, and Android Enterprise fully managed. " +
      "CA and trusted certificate references are resolved at runtime with no stored private keys or secrets. " +
      "Requires the Microsoft Cloud PKI license (Cloud PKI add-on, Microsoft Intune Suite, or Microsoft 365 E5).",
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
  return {
    id: category,
    label: CATEGORY_METADATA[category].label,
    description: CATEGORY_METADATA[category].description,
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
  const description = normalizeDescription(
    profile.description as string | undefined,
    "Enrollment profile imported by Intune Hydration Kit."
  );
  return isEspEnrollmentProfile(profile)
    ? appendHelpNote(description, ESP_USERLESS_DEVICE_NOTE)
    : description;
}

function securityBaselineItemDescription(policy: {
  description?: string;
  name: string;
  _securityBaselineFilePath: string;
}): string {
  const description = normalizeDescription(
    policy.description,
    "Microsoft security baseline imported by Intune Hydration Kit."
  );
  return isMdeSecurityBaseline(`${policy._securityBaselineFilePath} ${policy.name}`)
    ? appendHelpNote(description, MDE_BASELINE_ASSIGNMENT_WARNING)
    : description;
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
      description: isOibPolicyOverlappingMdeBaseline(`${file.path} ${file.displayName}`, file.platform)
        ? appendHelpNote(description, MDE_BASELINE_ASSIGNMENT_WARNING)
        : description,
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
  ]));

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
  const baseSlugs = items.map(getTemplateBaseSlug);
  const counts = new Map<string, number>();
  baseSlugs.forEach((slug) => counts.set(slug, (counts.get(slug) ?? 0) + 1));

  return items.map((item, index) => {
    const baseSlug = baseSlugs[index];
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
    default:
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
    default:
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
