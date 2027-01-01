/**
 * Operator help shown next to Windows baseline and ESP templates.
 * These notes stay in the UI and catalog; they are not written into Graph payloads.
 * Long assignment warnings live in the project README so the catalog can stay short.
 */

export const PROJECT_README_BASE =
  "https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp/blob/main/README.md";

export const MDE_BASELINE_HELP_URL = `${PROJECT_README_BASE}#microsoft-security-baselines`;
export const ESP_HELP_URL =
  `${PROJECT_README_BASE}#enrollment-status-page`;

export const MDE_BASELINE_ASSIGNMENT_WARNING =
  "Do not assign the Microsoft Defender for Endpoint security baseline to the same devices as the OpenIntuneBaseline BitLocker (OS Disk), Defender Antivirus AV Configuration, Defender Antivirus Additional Configuration, Attack Surface Reduction, Windows Firewall Configuration, Microsoft Edge Security, Internet Explorer (Legacy) Security, Device Security Hardening, or Device Guard, Credential Guard and HVCI policies. They share settings and Intune reports conflicts.";

export const ESP_USERLESS_DEVICE_NOTE =
  "For userless devices (bulk provisioning package or shared devices) the default ESP blocks required Win32 apps because the device stays in the AccountSetup phase. Exclude those devices from the default ESP assignment, or deploy a custom OMA-URI profile setting ./Device/Vendor/MSFT/DMClient/Provider/MS DM Server/FirstSyncStatus/SkipUserStatusPage to Boolean true.";

export const APPLE_UPDATE_PREREQUISITE_NOTE =
  "Apple software updates require iOS/iPadOS 17.0 or later, or macOS 14.0 or later. Enforce Targeted Version needs a Target OS Version and a Target Date Time before import, and must not be assigned alongside Enforce Latest Version.";

export const CLOUD_PKI_LICENSE_NOTE =
  "Requires the Microsoft Cloud PKI license (Cloud PKI add-on, Microsoft Intune Suite, or Microsoft 365 E5).";

export const WINDOWS_UPDATE_LICENSE_NOTE =
  "Requires a Windows Autopatch entitlement: Windows Enterprise E3/E5/F3, Windows Education A3/A5, Windows VDA E3/E5, Microsoft 365 Business Premium, Microsoft 365 E3/E5/F3/A3/A5, or Windows 365 Enterprise.";

/**
 * OpenIntuneBaseline Windows Settings Catalog paths whose setting definition IDs
 * overlap the bundled Microsoft Defender for Endpoint security baseline.
 */
export const MDE_BASELINE_OVERLAPPING_OIB_PATHS = [
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (Audit Mode) - v3.1.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Attack Surface Reduction - D - ASR Rules (L2) - v3.7.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Defender Antivirus - D - AV Configuration - v4.0.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Encryption - D - BitLocker (OS Disk) - v3.7.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Windows Firewall - D - Firewall Configuration - v3.1.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Defender Antivirus - D - Additional Configuration - v4.0.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Device Security - D - Security Hardening - v4.0.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Device Security - U - Device Guard, Credential Guard and HVCI - v3.7.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Internet Explorer (Legacy) - D - Security - v4.0.json",
  "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - SC - Microsoft Edge - D - Security - v4.0.json",
] as const;

const ESP_ODATA_TYPE = "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration";
const overlappingOibPathSet = new Set<string>(MDE_BASELINE_OVERLAPPING_OIB_PATHS);

export function appendHelpNote(description: string, note: string): string {
  const trimmed = description.trim();
  if (!trimmed) return note;
  if (trimmed.includes(note)) return trimmed;
  const prefix = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  return `${prefix} ${note}`;
}

export function isMdeSecurityBaseline(pathOrName: string): boolean {
  return pathOrName.includes("Microsoft Defender for Endpoint");
}

export function isOibPolicyOverlappingMdeBaseline(pathOrName: string, platform?: string): boolean {
  if (platform && platform !== "WINDOWS") return false;
  for (const overlappingPath of overlappingOibPathSet) {
    if (pathOrName.includes(overlappingPath)) return true;
  }
  return false;
}

export function isEspEnrollmentProfile(profile: {
  "@odata.type"?: unknown;
  displayName?: unknown;
  name?: unknown;
}): boolean {
  if (profile["@odata.type"] === ESP_ODATA_TYPE) return true;
  return String(profile.displayName ?? profile.name ?? "").includes("Enrollment Status Page");
}
