/** A small copy of the IntuneHydrationKit module layout for tests of the sync and the parity check. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

import { hashTemplateFile } from "@/scripts/lib/templateCatalog";

export const SHA = "a".repeat(40);
const tempDirs: string[] = [];

export function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "template-sync-test-"));
  tempDirs.push(dir);
  return dir;
}

export function write(root: string, relativePath: string, content: string | Buffer): void {
  const filePath = path.join(root, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

export const MODULE_FILES: Record<string, string> = {
  "AppProtection/Android.json": '{"@odata.type":"#microsoft.graph.androidManagedAppProtection","displayName":"Android"}',
  "AppleUpdates/MACOS/IntuneManagement/SettingsCatalog/macOS - Update.json": '{"name":"macOS - Update","platforms":"macOS","settings":[]}',
  "Certificates/CloudPKI/Cloud-PKI-Root-CA.json": '{"@odata.type":"#microsoft.graph.cloudCertificationAuthority","displayName":"Cloud PKI Root CA","cloudCertificationAuthorityType":"rootCertificationAuthority"}',
  "Compliance/Windows.json": '{"@odata.type":"#microsoft.graph.windows10CompliancePolicy","displayName":"Windows"}',
  "ConditionalAccess/Block legacy authentication.json": '{"displayName":"Block legacy authentication"}',
  "DynamicGroups/OS-Groups.json": '{"groups":[{"displayName":"A","description":"a"},{"displayName":"B","description":"b"}]}',
  "EndpointPrivilegeManagement/WINDOWS/IntuneManagement/SettingsCatalog/Win - EPM - Elevation Settings.json": '{"name":"Win - EPM - Elevation Settings","platforms":"windows10","settings":[]}',
  "Enrollment/Windows-ESP-Profile.json": '{"displayName":"ESP"}',
  "Filters/Android-Filters.json": '{"filters":[{"displayName":"F","description":"f","platform":"android","rule":"r"}]}',
  "SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/Win - Security Baseline.json": '{"name":"Win - Security Baseline","platforms":"windows10","settings":[]}',
  "MaintenanceWindows/WINDOWS/IntuneManagement/SettingsCatalog/Win - Maintenance Window.json": '{"name":"Win - Maintenance Window","platforms":"windows10","settings":[]}',
  "Notifications/First-Warning.json": '{"displayName":"First Warning"}',
  "Remediations/Windows-Time-Sync/Windows-Time-Sync.json": '{"displayName":"Time Sync","detectionScriptFile":"detect.ps1","remediationScriptFile":"remediate.ps1"}',
  "Remediations/Windows-Time-Sync/detect.ps1": "exit 0",
  "Remediations/Windows-Time-Sync/remediate.ps1": "exit 0",
  "StaticGroups/Static-Groups.json": '{"groups":[{"displayName":"S","description":"s"}]}',
  "WindowsUpdates/Windows-Feature-Update-25H2.json": '{"@odata.type":"#microsoft.graph.windowsFeatureUpdateProfile","displayName":"Windows 11 25H2 Feature Update","featureUpdateVersion":"Windows 11, version 25H2"}',
  "OpenIntuneBaseline/WINDOWS/PolicyManifest.json": '{"oibVersion":"v4.0.1"}',
  "OpenIntuneBaseline/WINDOWS/IntuneManagement/SettingsCatalog/Win - Policy.json": '{"name":"Win - Policy"}',
  "OpenIntuneBaseline/BYOD/IntuneManagement/AppProtection/Android - BYOD.json": '{"displayName":"Android - BYOD"}',
  "CISBaselines/1.0 - Android Benchmarks/Android Compliance/Policy.json": '{"displayName":"Policy"}',
  "CISBaselines/1.0 - Android Benchmarks/Android Compliance/ReadMe.txt": "not a template",
  "MobileApps/Windows/App.json": '{"displayName":"App"}',
};

/** The module's Win32 upload policy, as in its catalog manifest. */
export const WIN32_UPLOAD = {
  terminalStateSuffixes: ["Failed", "TimedOut"],
  sameUrlAuthRetryDelaysMs: [2000, 4000, 8000, 16000, 16000],
  appAttempts: 3,
  appRemovalWaitDelaysMs: [2000, 4000, 8000, 16000, 30000],
  renewalRefusedMessage: "SAS renewal can not be started",
  contentNotCommittedMessage: "cannot be updated before the first content version is committed",
};

export function createModule(files: Record<string, string | Buffer> = MODULE_FILES): string {
  const moduleDir = tempDir();
  const categories: Record<string, { count: number; files: Record<string, string> }> = {};

  for (const [relativePath, content] of Object.entries(files)) {
    write(moduleDir, `Templates/${relativePath}`, content);
    const [category, ...rest] = relativePath.split("/");
    categories[category] ??= { count: 0, files: {} };
    categories[category].count += 1;
    categories[category].files[rest.join("/")] = hashTemplateFile(path.join(moduleDir, "Templates", relativePath));
  }

  write(
    moduleDir,
    "Templates/catalog.manifest.json",
    JSON.stringify({
      moduleVersion: "9.9.9",
      importKeys: ["cisBaselines"],
      graphScopes: ["Group.ReadWrite.All"],
      win32Upload: WIN32_UPLOAD,
      categories,
    })
  );
  return moduleDir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

