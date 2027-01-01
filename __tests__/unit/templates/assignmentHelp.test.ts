import { describe, expect, it } from "vitest";

import {
  appendHelpNote,
  ESP_USERLESS_DEVICE_NOTE,
  isEspEnrollmentProfile,
  isMdeSecurityBaseline,
  isOibPolicyOverlappingMdeBaseline,
  MDE_BASELINE_ASSIGNMENT_WARNING,
} from "@/templates/assignmentHelp";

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
    expect(MDE_BASELINE_ASSIGNMENT_WARNING).toContain("BitLocker startup PIN policy");
  });
});
