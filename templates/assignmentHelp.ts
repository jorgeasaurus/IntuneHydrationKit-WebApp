/**
 * Operator help shown next to Windows baseline and ESP templates.
 * These notes stay in the UI and catalog; they are not written into Graph payloads.
 * Long assignment warnings live in the project README so the catalog can stay short.
 */

export const PROJECT_README_BASE =
  "https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp/blob/dev/README.md";

export const MDE_BASELINE_HELP_URL = `${PROJECT_README_BASE}#microsoft-security-baselines`;
export const ESP_HELP_URL =
  "https://learn.microsoft.com/en-us/intune/device-enrollment/windows/setup-status-page";

export const MDE_BASELINE_ASSIGNMENT_WARNING =
  "Do not assign the Microsoft Defender for Endpoint security baseline to the same devices as the OpenIntuneBaseline BitLocker (OS Disk), Defender Antivirus AV Configuration, Defender Antivirus Additional Configuration, Attack Surface Reduction, Windows Firewall Configuration, Microsoft Edge Security, Internet Explorer (Legacy) Security, Device Security Hardening, or Device Guard, Credential Guard and HVCI policies. They share settings and Intune reports conflicts.";

export const ESP_USERLESS_DEVICE_NOTE =
  "For userless devices (bulk provisioning package or shared devices) the default ESP blocks required Win32 apps because the device stays in the AccountSetup phase. Exclude those devices from the default ESP assignment, or deploy a custom OMA-URI profile setting ./Device/Vendor/MSFT/DMClient/Provider/MS DM Server/FirstSyncStatus/SkipUserStatusPage to Boolean true.";

/** Short catalog sentence. The full assignment warning is on MDE_BASELINE_HELP_URL. */
export const MDE_BASELINE_ASSIGNMENT_SUMMARY =
  "Do not assign overlapping Defender or OpenIntuneBaseline policies to the same devices.";

/** Short catalog sentence. The full userless-device note is on ESP_HELP_URL. */
export const ESP_USERLESS_DEVICE_SUMMARY =
  "Userless devices can stall on the default Enrollment Status Page.";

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
