import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  appendHelpNote,
  ESP_USERLESS_DEVICE_NOTE,
  isEspEnrollmentProfile,
  isMdeSecurityBaseline,
  isOibPolicyOverlappingMdeBaseline,
  MDE_BASELINE_ASSIGNMENT_WARNING,
  MDE_BASELINE_HELP_URL,
  MDE_BASELINE_OVERLAPPING_OIB_PATHS,
  ESP_HELP_URL,
} from "@/templates/assignmentHelp";

const MDE_BASELINE_PATH = path.join(
  process.cwd(),
  "public/IntuneTemplates/SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1.json"
);
const OIB_ROOT = path.join(process.cwd(), "public/IntuneTemplates/OpenIntuneBaseline");

function collectSettingDefinitionIds(node: unknown, ids: Set<string>): void {
  if (node == null) return;
  if (Array.isArray(node)) {
    for (const item of node) collectSettingDefinitionIds(item, ids);
    return;
  }
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record.settingDefinitionId === "string") {
      ids.add(record.settingDefinitionId);
    }
    for (const value of Object.values(record)) {
      collectSettingDefinitionIds(value, ids);
    }
  }
}

function walkJsonFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonFiles(fullPath, files);
    else if (entry.name.endsWith(".json")) files.push(fullPath);
  }
  return files;
}

function settingDefinitionIdsFromFile(filePath: string): Set<string> {
  const ids = new Set<string>();
  collectSettingDefinitionIds(JSON.parse(readFileSync(filePath, "utf8")), ids);
  return ids;
}

describe("assignment help", () => {
  it("appends a note once", () => {
    expect(appendHelpNote("Default ESP.", ESP_USERLESS_DEVICE_NOTE)).toBe(
      `Default ESP. ${ESP_USERLESS_DEVICE_NOTE}`
    );
    expect(appendHelpNote("Imported by Intune Hydration Kit", ESP_USERLESS_DEVICE_NOTE)).toBe(
      `Imported by Intune Hydration Kit. ${ESP_USERLESS_DEVICE_NOTE}`
    );
    expect(appendHelpNote(`Default ESP. ${ESP_USERLESS_DEVICE_NOTE}`, ESP_USERLESS_DEVICE_NOTE)).toBe(
      `Default ESP. ${ESP_USERLESS_DEVICE_NOTE}`
    );
  });

  it("identifies the MDE baseline, overlapping Windows OIB policies, and the ESP profile", () => {
    expect(isMdeSecurityBaseline("Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1")).toBe(true);
    expect(isMdeSecurityBaseline("Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512")).toBe(false);

    expect(
      isOibPolicyOverlappingMdeBaseline(
        "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Encryption - D - BitLocker (OS Disk) - v3.7.json",
        "WINDOWS"
      )
    ).toBe(true);
    expect(
      isOibPolicyOverlappingMdeBaseline(
        "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Windows Firewall - D - Firewall Configuration - v3.1.json",
        "WINDOWS"
      )
    ).toBe(true);
    expect(
      isOibPolicyOverlappingMdeBaseline(
        "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Defender Antivirus - D - Security Experience - v4.0.json",
        "WINDOWS"
      )
    ).toBe(false);
    expect(
      isOibPolicyOverlappingMdeBaseline(
        "WINDOWS/IntuneManagement/SettingsCatalog/Win - OIB - ES - Defender Antivirus Updates - Ring 1 - Pilot - v3.4.json",
        "WINDOWS"
      )
    ).toBe(false);
    expect(
      isOibPolicyOverlappingMdeBaseline(
        "WINDOWS/IntuneManagement/CompliancePolicies/Win - OIB - CP - Device Health - U - BitLocker - v4.0.json",
        "WINDOWS"
      )
    ).toBe(false);
    expect(
      isOibPolicyOverlappingMdeBaseline(
        "MACOS/IntuneManagement/SettingsCatalog/MacOS - OIB - SC - Defender Antivirus - D - MDE Configuration - v2.0.json",
        "MACOS"
      )
    ).toBe(false);

    expect(
      isEspEnrollmentProfile({
        "@odata.type": "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration",
        displayName: "[IHD] Intune Default Enrollment Status Page",
      })
    ).toBe(true);
    expect(isEspEnrollmentProfile({ displayName: "[IHD] Windows Autopilot Profile" })).toBe(false);
    expect(MDE_BASELINE_ASSIGNMENT_WARNING).toContain("Windows Firewall Configuration");
    expect(MDE_BASELINE_ASSIGNMENT_WARNING).not.toContain("Defender update");
    expect(ESP_USERLESS_DEVICE_NOTE).toContain(
      "./Device/Vendor/MSFT/DMClient/Provider/MS DM Server/FirstSyncStatus/SkipUserStatusPage"
    );
    expect(ESP_USERLESS_DEVICE_NOTE).not.toContain("SkipUserStatusPage set to 1");
    expect(MDE_BASELINE_HELP_URL).toBe(
      "https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp/blob/main/README.md#microsoft-security-baselines"
    );
    expect(ESP_HELP_URL).toBe(
      "https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp/blob/main/README.md#enrollment-status-page"
    );
  });

  it("lists every OpenIntuneBaseline template whose setting definition IDs overlap the MDE baseline", () => {
    const mdeIds = settingDefinitionIdsFromFile(MDE_BASELINE_PATH);
    const overlappingPaths: string[] = [];

    for (const filePath of walkJsonFiles(OIB_ROOT)) {
      const relativePath = path.relative(OIB_ROOT, filePath).split(path.sep).join("/");
      if (relativePath === "manifest.json") continue;
      const templateIds = settingDefinitionIdsFromFile(filePath);
      const overlapCount = [...templateIds].filter((id) => mdeIds.has(id)).length;
      if (overlapCount > 0) overlappingPaths.push(relativePath);
    }

    expect(overlappingPaths.toSorted()).toEqual([...MDE_BASELINE_OVERLAPPING_OIB_PATHS].toSorted());
  });
});
