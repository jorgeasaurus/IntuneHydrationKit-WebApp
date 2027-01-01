import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getPlatformFilterOrder,
  loadTemplateDocumentationCatalog,
  TEMPLATE_PLATFORMS,
} from "@/lib/templates/catalog";

describe("template catalog platforms", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const filePath = path.join(process.cwd(), "public", decodeURIComponent(url));
        return new Response(new Uint8Array(readFileSync(filePath)));
      })
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("gives every bundled template a canonical platform or none", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const platforms = new Set(
      catalog.items.map((item) => item.platform).filter(Boolean)
    );

    for (const platform of platforms) {
      expect(TEMPLATE_PLATFORMS).toContain(platform);
    }
    expect(getPlatformFilterOrder(catalog.items.map((item) => item.platform))).toEqual([
      "Windows",
      "macOS",
      "iOS/iPadOS",
      "Android",
      "Linux",
      "Identity",
    ]);
  });

  it("maps OIB BYOD and Windows 365 folders to device platforms", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const baselineItems = catalog.items.filter((item) => item.category === "baseline");
    const byodItems = baselineItems.filter((item) => item.sourcePath?.startsWith("BYOD/"));
    const cloudPcItems = baselineItems.filter((item) =>
      item.sourcePath?.startsWith("WINDOWS365/")
    );

    expect(byodItems.map((item) => item.platform).toSorted()).toEqual([
      "Android",
      "iOS/iPadOS",
    ]);
    expect(byodItems.every((item) => item.subcategory === "BYOD (Bring Your Own Device)")).toBe(
      true
    );
    expect(cloudPcItems.length).toBeGreaterThan(0);
    expect(cloudPcItems.every((item) => item.platform === "Windows")).toBe(true);
    expect(cloudPcItems.every((item) => item.subcategory === "Windows 365 Cloud PC")).toBe(true);
  });

  it("maps the OIB IOS folder to iOS/iPadOS", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const iosItems = catalog.items.filter(
      (item) => item.category === "baseline" && item.sourcePath?.startsWith("IOS/")
    );

    expect(iosItems).toHaveLength(9);
    expect(iosItems.every((item) => item.platform === "iOS/iPadOS")).toBe(true);
    expect(iosItems.every((item) => item.subcategory === "iOS/iPadOS")).toBe(true);
  });

  it("adds assignment help to the MDE baseline, overlapping OIB policies, and the ESP template", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const mdeBaseline = catalog.items.find(
      (item) =>
        item.category === "securityBaselines" &&
        item.sourcePath?.includes("Microsoft Defender for Endpoint")
    );
    const oibBitLocker = catalog.items.find(
      (item) => item.category === "baseline" && item.sourcePath?.includes("BitLocker (OS Disk)")
    );
    const oibFirewall = catalog.items.find(
      (item) =>
        item.category === "baseline" && item.sourcePath?.includes("Windows Firewall - D - Firewall Configuration")
    );
    const oibDefenderSecurityExperience = catalog.items.find(
      (item) =>
        item.category === "baseline" &&
        item.sourcePath?.includes("Defender Antivirus - D - Security Experience")
    );
    const oibDefenderUpdateRing = catalog.items.find(
      (item) =>
        item.category === "baseline" &&
        item.sourcePath?.includes("Defender Antivirus Updates - Ring 1 - Pilot")
    );
    const oibComplianceBitLocker = catalog.items.find(
      (item) =>
        item.category === "baseline" && item.sourcePath?.includes("Device Health - U - BitLocker")
    );
    const esp = catalog.items.find(
      (item) => item.category === "enrollment" && item.displayName.includes("Enrollment Status Page")
    );

    expect(mdeBaseline?.description).toContain("They share settings and Intune reports conflicts.");
    expect(oibBitLocker?.description).toContain("They share settings and Intune reports conflicts.");
    expect(oibFirewall?.description).toContain("They share settings and Intune reports conflicts.");
    expect(oibDefenderSecurityExperience?.description).not.toContain(
      "They share settings and Intune reports conflicts."
    );
    expect(oibDefenderUpdateRing?.description).not.toContain(
      "They share settings and Intune reports conflicts."
    );
    expect(oibComplianceBitLocker?.description).not.toContain(
      "They share settings and Intune reports conflicts."
    );
    expect(esp?.description).toContain("AccountSetup phase");
    expect(esp?.description).toContain(
      "./Device/Vendor/MSFT/DMClient/Provider/MS DM Server/FirstSyncStatus/SkipUserStatusPage"
    );
    expect(esp?.description).not.toContain("SkipUserStatusPage set to 1");
  });

  it("maps Graph device filter platforms to canonical labels", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const filterPlatforms = new Set(
      catalog.items.filter((item) => item.category === "filters").map((item) => item.platform)
    );

    expect(filterPlatforms).toEqual(new Set(["Windows", "macOS", "iOS/iPadOS", "Android"]));
  });
});
