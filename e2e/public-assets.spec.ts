import { test, expect } from "@playwright/test";

/**
 * Signed-out checks that need no Microsoft Graph connection.
 *
 * Graph error handling (401, 403, 429, 500 and UnknownError) runs only after
 * sign-in, so a signed-out browser cannot reach it. The unit tests in
 * __tests__/unit/graph and __tests__/unit/utils/retry.test.ts cover it.
 */

test.describe("Signed-out Graph isolation", () => {
  for (const path of ["/", "/templates"]) {
    test(`${path} sends no Graph requests before sign-in`, async ({ page }) => {
      const graphRequests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).hostname.endsWith("graph.microsoft.com")) {
          graphRequests.push(request.url());
        }
      });

      await page.goto(path);
      await page.waitForLoadState("networkidle");

      expect(graphRequests).toEqual([]);
    });
  }
});

test.describe("Template files", () => {
  test("serves DynamicGroups JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/DynamicGroups/OS-Groups.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty("groups");
    expect(Array.isArray(data.groups)).toBe(true);
    expect(data.groups.length).toBeGreaterThan(0);
    expect(data.groups[0]).toHaveProperty("displayName");
  });

  test("serves Filters JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/Filters/Windows-Manufacturer-Filters.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty("filters");
  });

  test("serves ConditionalAccess JSON files", async ({ page }) => {
    for (const file of [
      "Block legacy authentication.json",
      "Require compliant device.json",
      "Require app protection policy.json",
    ]) {
      const resp = await page.request.get(`/IntuneTemplates/ConditionalAccess/${encodeURIComponent(file)}`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("displayName");
      expect(data).toHaveProperty("conditions");
    }
  });

  test("serves Compliance JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/Compliance/Windows-Compliance-Policy.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty(["@odata.type"]);
  });

  test("serves AppProtection JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/AppProtection/Android-App-Protection.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty(["@odata.type"]);
    expect(data).toHaveProperty("displayName");
  });

  test("serves Enrollment JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/Enrollment/Windows-ESP-Profile.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty(["@odata.type"]);
    expect(data).toHaveProperty("displayName");
  });

  test("serves Notification JSON files", async ({ page }) => {
    for (const file of ["First-Warning.json", "Second-Warning.json", "Final-Warning.json"]) {
      const resp = await page.request.get(`/IntuneTemplates/Notifications/${file}`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("displayName");
    }
  });

  test("serves Remediation JSON files and their scripts", async ({ page }) => {
    for (const folder of ["Windows-Disk-Cleanup", "Windows-Time-Sync"]) {
      const resp = await page.request.get(`/IntuneTemplates/Remediations/${folder}/${folder}.json`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("displayName");
      for (const script of [data.detectionScriptFile, data.remediationScriptFile]) {
        const scriptResp = await page.request.get(`/IntuneTemplates/Remediations/${folder}/${script}`);
        expect(scriptResp.ok()).toBe(true);
        expect((await scriptResp.text()).trim()).not.toBe("");
      }
    }
  });

  test("serves Windows feature update JSON files", async ({ page }) => {
    for (const version of ["25H2", "26H2"]) {
      const resp = await page.request.get(`/IntuneTemplates/WindowsUpdates/Windows-Feature-Update-${version}.json`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty(["@odata.type"], "#microsoft.graph.windowsFeatureUpdateProfile");
      expect(data).toHaveProperty("featureUpdateVersion", `Windows 11, version ${version}`);
    }
  });

  test("serves Windows quality update JSON files", async ({ page }) => {
    for (const [variant, hotpatchEnabled] of [["Hotpatch", true], ["Standard", false]] as const) {
      const resp = await page.request.get(`/IntuneTemplates/WindowsUpdates/Windows-Quality-Update-${variant}.json`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty(["@odata.type"], "#microsoft.graph.windowsQualityUpdatePolicy");
      expect(data).toHaveProperty("hotpatchEnabled", hotpatchEnabled);
    }
  });

  test("serves StaticGroups JSON files", async ({ page }) => {
    const resp = await page.request.get(
      "/IntuneTemplates/StaticGroups/Static-Groups.json"
    );
    expect(resp.ok()).toBe(true);
    const data = await resp.json();
    expect(data).toHaveProperty("groups");
    expect(data.groups).toHaveLength(5);
  });

  test("serves MaintenanceWindows JSON files", async ({ page }) => {
    for (const file of [
      "Win - Maintenance Window - Monthly Fourth Saturday.json",
      "Win - Maintenance Window - Weekly Sunday Overnight.json",
    ]) {
      const resp = await page.request.get(
        `/IntuneTemplates/MaintenanceWindows/WINDOWS/IntuneManagement/SettingsCatalog/${encodeURIComponent(file)}`
      );
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("name");
      expect(data).toHaveProperty("templateReference.templateId");
      expect(Array.isArray(data.settings)).toBe(true);
    }
  });

  test("serves Cloud PKI certificate JSON files", async ({ page }) => {
    for (const [file, expectedType] of [
      ["CloudPKI/Cloud-PKI-Root-CA.json", "#microsoft.graph.cloudCertificationAuthority"],
      ["CloudPKI/Cloud-PKI-Issuing-CA.json", "#microsoft.graph.cloudCertificationAuthority"],
      ["Windows/Windows-Cloud-PKI-Trusted-Root.json", "#microsoft.graph.windows81TrustedRootCertificate"],
      ["Windows/Windows-Cloud-PKI-Trusted-Issuing-CA.json", "#microsoft.graph.windows81TrustedRootCertificate"],
      ["Windows/Windows-Cloud-PKI-SCEP-User-Certificate.json", "#microsoft.graph.windows81SCEPCertificateProfile"],
      ["macOS/macOS-Cloud-PKI-Trusted-Root.json", "#microsoft.graph.macOSTrustedRootCertificate"],
      ["macOS/macOS-Cloud-PKI-Trusted-Issuing-CA.json", "#microsoft.graph.macOSTrustedRootCertificate"],
      ["macOS/macOS-Cloud-PKI-SCEP-User-Certificate.json", "#microsoft.graph.macOSScepCertificateProfile"],
      ["iOS/iOS-Cloud-PKI-Trusted-Root.json", "#microsoft.graph.iosTrustedRootCertificate"],
      ["iOS/iOS-Cloud-PKI-Trusted-Issuing-CA.json", "#microsoft.graph.iosTrustedRootCertificate"],
      ["iOS/iOS-Cloud-PKI-SCEP-User-Certificate.json", "#microsoft.graph.iosScepCertificateProfile"],
      ["Android/Android-Enterprise-Fully-Managed-Cloud-PKI-Trusted-Root.json", "#microsoft.graph.androidDeviceOwnerTrustedRootCertificate"],
      ["Android/Android-Enterprise-Fully-Managed-Cloud-PKI-Trusted-Issuing-CA.json", "#microsoft.graph.androidDeviceOwnerTrustedRootCertificate"],
      ["Android/Android-Enterprise-Fully-Managed-Cloud-PKI-SCEP-User-Certificate.json", "#microsoft.graph.androidDeviceOwnerScepCertificateProfile"],
    ] as const) {
      const resp = await page.request.get(`/IntuneTemplates/Certificates/${file}`);
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty(["@odata.type"], expectedType);
      expect(data).toHaveProperty("displayName");
    }
  });

  test("serves SecurityBaselines JSON files", async ({ page }) => {
    for (const file of [
      "Win - Security Baseline - Microsoft 365 Apps for Enterprise - Version 2512.json",
      "Win - Security Baseline - Microsoft Defender for Endpoint - Version 24H1.json",
    ]) {
      const resp = await page.request.get(
        `/IntuneTemplates/SecurityBaselines/WINDOWS/IntuneManagement/SettingsCatalog/${encodeURIComponent(file)}`
      );
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("name");
      expect(data).toHaveProperty("templateReference.templateFamily", "baseline");
      expect(Array.isArray(data.settings)).toBe(true);
    }
  });

  test("serves EndpointPrivilegeManagement JSON files", async ({ page }) => {
    for (const file of [
      "Win - EPM - Elevation Settings - Deny Unmanaged Elevations.json",
      "Win - EPM - Elevation Rules - User Confirmed Elevation.json",
    ]) {
      const resp = await page.request.get(
        `/IntuneTemplates/EndpointPrivilegeManagement/WINDOWS/IntuneManagement/SettingsCatalog/${encodeURIComponent(file)}`
      );
      expect(resp.ok()).toBe(true);
      const data = await resp.json();
      expect(data).toHaveProperty("name");
      expect(data).toHaveProperty("templateReference.templateFamily", "endpointSecurityEndpointPrivilegeManagement");
      expect(Array.isArray(data.settings)).toBe(true);
    }
  });
});
