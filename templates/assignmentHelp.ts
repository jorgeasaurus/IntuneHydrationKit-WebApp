/**
 * Operator help shown next to Windows baseline and ESP templates.
 * These notes stay in the UI and catalog; they are not written into Graph payloads.
 */

export const MDE_BASELINE_ASSIGNMENT_WARNING =
  "Do not assign the Microsoft Defender for Endpoint security baseline to the same devices as the OIB Defender, Attack Surface Reduction, or Internet Explorer policies, or the BitLocker startup PIN policy. They overlap and Intune reports conflicts.";

export const ESP_USERLESS_DEVICE_NOTE =
  "The default ESP (SkipUserStatusPage=0) blocks required Win32 apps on userless devices (bulk provisioning / shared devices) because they stay in AccountSetup. Use an ESP with SkipUserStatusPage set to 1 for those devices.";

const ESP_ODATA_TYPE = "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration";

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
  return (
    pathOrName.includes("Defender Antivirus") ||
    pathOrName.includes("Attack Surface Reduction") ||
    pathOrName.includes("Internet Explorer") ||
    pathOrName.includes("BitLocker (OS Disk)")
  );
}

export function isEspEnrollmentProfile(profile: {
  "@odata.type"?: unknown;
  displayName?: unknown;
  name?: unknown;
}): boolean {
  if (profile["@odata.type"] === ESP_ODATA_TYPE) return true;
  return String(profile.displayName ?? profile.name ?? "").includes("Enrollment Status Page");
}
