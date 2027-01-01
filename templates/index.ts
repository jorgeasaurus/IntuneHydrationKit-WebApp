/**
 * Central export for all Intune Hydration Kit templates
 */

import oibManifest from "@/public/IntuneTemplates/OpenIntuneBaseline/manifest.json";
import {
  ESP_HELP_URL,
  ESP_USERLESS_DEVICE_NOTE,
  MDE_BASELINE_ASSIGNMENT_WARNING,
  MDE_BASELINE_HELP_URL,
  PROJECT_README_BASE,
} from "./assignmentHelp";
import type { CISCategoryId } from "@/types/hydration";
import { DEVICE_FILTER_TEMPLATE_COUNT } from "./filterManifest";
import templateCatalog from "./generated/templateCatalog.json";
import {
  DYNAMIC_GROUP_TEMPLATE_COUNT,
  GROUP_TEMPLATE_COUNT,
  STATIC_GROUP_TEMPLATE_COUNT,
} from "./groupManifest";

export * from "./filterManifest";
export * from "./groupManifest";
export * from "./win32Apps";
import { getWin32AppTemplates, WINGET_CATALOG_WIN32_APPS } from "./win32Apps";

/**
 * Template metadata for UI display.
 * The counts come from the generated template catalog (`npm run generate:templates`).
 */
export const TEMPLATE_METADATA = {
  groups: {
    displayName: "Entra Groups",
    description: `Dynamic and static groups for device/user categorization (${DYNAMIC_GROUP_TEMPLATE_COUNT} dynamic + ${STATIC_GROUP_TEMPLATE_COUNT} static)`,
    count: GROUP_TEMPLATE_COUNT,
    icon: "Users",
  },
  filters: {
    displayName: "Device Filters",
    description: "Assignment filters for granular policy targeting",
    count: DEVICE_FILTER_TEMPLATE_COUNT,
    icon: "Filter",
  },
  baseline: {
    displayName: "OpenIntuneBaseline",
    searchDescription: `OpenIntuneBaseline v${oibManifest.windowsVersion} policies for Windows, macOS, iOS/iPadOS, BYOD, and Windows 365. ${MDE_BASELINE_ASSIGNMENT_WARNING}`,
    description: `OpenIntuneBaseline v${oibManifest.windowsVersion} policies for Windows, macOS, iOS/iPadOS, BYOD, and Windows 365 (avoid overlapping Defender assignments).`,
    helpUrl: MDE_BASELINE_HELP_URL,
    count: oibManifest.totalFiles,
    icon: "ShieldCheck",
  },
  compliance: {
    displayName: "Compliance Policies",
    description: "Device compliance policies for Windows, Apple, Android, and Linux",
    count: templateCatalog.compliance.length,
    icon: "Shield",
  },
  appProtection: {
    displayName: "App Protection",
    description: "Mobile application management (MAM) policies",
    count: templateCatalog.appProtection.length,
    icon: "Smartphone",
  },
  win32Apps: {
    displayName: "Win32 Apps",
    description: `Windows applications and Autopilot scripts packaged for Intune deployment (${WINGET_CATALOG_WIN32_APPS.length} WinGet catalog apps are opt-in)`,
    helpUrl: `${PROJECT_README_BASE}#win32-apps-and-winget-bootstrap`,
    count: getWin32AppTemplates().length,
    icon: "Package",
  },
  enrollment: {
    displayName: "Enrollment Profiles",
    searchDescription: `Windows Autopilot, ESP, Device Preparation, and Apple ADE profiles. ${ESP_USERLESS_DEVICE_NOTE}`,
    description: "Enrollment profiles for Autopilot, ESP, device preparation, and Apple ADE (userless devices can stall on the default ESP).",
    helpUrl: ESP_HELP_URL,
    count: templateCatalog.enrollment.length,
    icon: "Download",
  },
  notification: {
    displayName: "Notification Templates",
    description: "Compliance notification message templates with localized messages",
    count: templateCatalog.notification.length,
    icon: "Bell",
  },
  conditionalAccess: {
    displayName: "Conditional Access",
    description: "Microsoft starter pack CA policies (created in disabled state)",
    count: templateCatalog.conditionalAccess.length,
    icon: "Lock",
  },
  cisBaseline: {
    displayName: "CIS Intune Baselines",
    description: "CIS security benchmarks for Windows, macOS, iOS, Android, and browsers",
    count: templateCatalog.cisBaseline.totalFiles,
    icon: "ShieldAlert",
    hasSubcategories: true,
  },
  appleUpdates: {
    displayName: "Apple Software Updates",
    description: "Declarative device management (DDM) software update enforcement for macOS and iOS/iPadOS.",
    helpUrl: `${PROJECT_README_BASE}#apple-software-updates`,
    count: templateCatalog.appleUpdates.length,
    icon: "RefreshCw",
  },
  remediations: {
    displayName: "Windows Remediations",
    searchDescription: "Unassigned Windows detection and remediation script packages (device health scripts)",
    description: "Unassigned Windows detection and remediation script packages.",
    helpUrl: `${PROJECT_README_BASE}#windows-remediations`,
    count: templateCatalog.remediations.length,
    icon: "Wrench",
  },
  securityBaselines: {
    displayName: "Microsoft Security Baselines",
    searchDescription: `Unassigned Microsoft 365 Apps for Enterprise (Version 2512) and Microsoft Defender for Endpoint (Version 24H1) security baselines with Microsoft default values (Defender for Endpoint baseline requires a Defender for Endpoint license). ${MDE_BASELINE_ASSIGNMENT_WARNING}`,
    description:
      "Unassigned Microsoft 365 Apps and Defender for Endpoint security baselines with Microsoft default values.",
    helpUrl: MDE_BASELINE_HELP_URL,
    count: templateCatalog.securityBaselines.length,
    icon: "ShieldCheck",
  },
  endpointPrivilegeManagement: {
    displayName: "Endpoint Privilege Management",
    searchDescription: "Unassigned Windows EPM elevation settings (deny unmanaged elevations) and a user-confirmed elevation rule template (requires EPM add-on, Intune Suite, or Microsoft 365 E5)",
    description: "Unassigned Endpoint Privilege Management elevation settings and rules.",
    helpUrl: `${PROJECT_README_BASE}#endpoint-privilege-management`,
    count: templateCatalog.endpointPrivilegeManagement.length,
    icon: "Shield",
  },
  maintenanceWindows: {
    displayName: "Windows Maintenance Windows",
    searchDescription: "Windows update maintenance window policies for OS and driver updates (requires Windows 11 24H2 with KB5077181 or later)",
    description: "Windows update maintenance window policies for OS and driver updates.",
    helpUrl: `${PROJECT_README_BASE}#windows-update-maintenance-windows`,
    count: templateCatalog.maintenanceWindows.length,
    icon: "Clock",
  },
  windowsUpdates: {
    displayName: "Windows Updates",
    searchDescription: "Unassigned Windows feature update policies that pin Windows 11 25H2 or 26H2, and quality update policies (standard and hotpatch)",
    description: "Unassigned Windows feature update and quality update policies.",
    helpUrl: `${PROJECT_README_BASE}#windows-feature-and-quality-updates`,
    count: templateCatalog.windowsUpdates.length,
    icon: "RefreshCw",
  },
  cloudPki: {
    displayName: "Cloud PKI Certificates",
    searchDescription: "Microsoft Cloud PKI root and issuing CA with unassigned trusted root, trusted issuing CA, and SCEP user certificate profiles for Windows, macOS, iOS/iPadOS, and Android (requires Cloud PKI license)",
    description: "Microsoft Cloud PKI certification authorities and SCEP certificate profiles.",
    helpUrl: `${PROJECT_README_BASE}#cloud-pki-cas-and-scep-certificate-profiles`,
    count: templateCatalog.cloudPki.length,
    icon: "ShieldCheck",
  },
} as const;

interface CISCategoryMetadata {
  id: CISCategoryId;
  name: string;
  description: string;
  count: number;
}

/**
 * CIS Baseline category metadata, generated from the folders in public/CISIntuneBaselines.
 */
export const CIS_CATEGORY_METADATA = Object.fromEntries(
  templateCatalog.cisBaseline.categories.map((category) => [category.id, category])
) as Record<CISCategoryId, CISCategoryMetadata>;
