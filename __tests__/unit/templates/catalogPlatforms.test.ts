import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { matchesTemplateSearch } from "@/lib/templates/presentation";
import {
  getPlatformFilterOrder,
  loadTemplateDocumentationCatalog,
  TEMPLATE_PLATFORMS,
} from "@/lib/templates/catalog";

describe("template catalog platforms", () => {
  it("keeps original description keywords searchable after shortening", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const android = catalog.items.find(
      (item) => item.displayName.includes("Android Enterprise Basic Data Protection")
    )!;
    expect(android.description).not.toContain("attestation");
    expect(matchesTemplateSearch(android, "attestation")).toBe(true);

    const esp = catalog.items.find(
      (item) => item.category === "enrollment" && item.displayName.includes("Enrollment Status Page")
    )!;
    expect(esp.description).not.toContain("SkipUserStatusPage");
    expect(matchesTemplateSearch(esp, "SkipUserStatusPage")).toBe(true);
  });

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

  it("shows long descriptions as one short sentence with a link to existing details", async () => {
    const catalog = await loadTemplateDocumentationCatalog();
    const readme = readFileSync(path.join(process.cwd(), "README.md"), "utf8");
    const anchors = new Set(
      readme
        .split("\n")
        .filter((line) => /^#{1,6} /.test(line))
        .map((line) =>
          line
            .replace(/^#{1,6} /, "")
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_ -]/gu, "")
            .replace(/ /g, "-")
        )
    );
    const entries = [
      ...catalog.categories.map((category) => ({ name: category.label, ...category })),
      ...catalog.items.map((item) => ({ name: item.displayName, ...item })),
    ];
    for (const entry of entries) {
      const text = entry.description
        .replace(/\s*(?:-\s*)?Imported by Intune Hydration Kit\.?\s*$/, "")
        .trim();
      expect(text.length, entry.name).toBeLessThanOrEqual(180);
      if (!entry.helpUrl) continue;
      expect(text.split(/(?<=[.!?])\s+/), entry.name).toHaveLength(1);
      if (entry.helpUrl.startsWith("/templates/")) {
        expect(entry.helpUrl, entry.name).toMatch(/^\/templates\/[a-z0-9-]+$/);
        continue;
      }
      const url = new URL(entry.helpUrl);
      expect(url.hostname, entry.helpUrl).toBe("github.com");
      expect(url.pathname, entry.helpUrl).toBe(
        "/jorgeasaurus/IntuneHydrationKit-WebApp/blob/main/README.md"
      );
      expect(anchors.has(url.hash.slice(1)), entry.helpUrl).toBe(true);
    }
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

    expect(mdeBaseline?.description).toContain("must not share devices");
    expect(mdeBaseline?.helpUrl).toBe(`/templates/${mdeBaseline?.slug}`);
    expect(mdeBaseline?.searchDescription).toContain("Do not assign the Microsoft Defender for Endpoint security baseline");
    expect(oibBitLocker?.description).toContain("must not share devices");
    expect(oibBitLocker?.helpUrl).toBe(`/templates/${oibBitLocker?.slug}`);
    expect(oibFirewall?.description).toContain("must not share devices");
    expect(oibDefenderSecurityExperience?.description).not.toContain(
      "must not share devices"
    );
    expect(oibDefenderUpdateRing?.description).not.toContain(
      "must not share devices"
    );
    expect(oibComplianceBitLocker?.description).not.toContain(
      "must not share devices"
    );
    expect(esp?.description).toContain("can stall on userless devices");
    expect(esp?.helpUrl).toBe(`/templates/${esp?.slug}`);
    expect(esp?.searchDescription).toContain("SkipUserStatusPage");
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
