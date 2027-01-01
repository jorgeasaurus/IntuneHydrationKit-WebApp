import { describe, expect, it } from "vitest";

import { PLATFORM_CATEGORIES, platformMatchesItem } from "@/components/wizard/targetSelectionModel";
import { IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";

describe("enrollment platform filters", () => {
  it("includes enrollment in the macOS and iOS/iPadOS platform categories", () => {
    expect(PLATFORM_CATEGORIES.macos).toContain("enrollment");
    expect(PLATFORM_CATEGORIES.ios).toContain("enrollment");
    expect(PLATFORM_CATEGORIES.windows).toContain("enrollment");
  });

  it("matches ADE enrollment profiles to their Apple platforms", () => {
    const iosAde = {
      displayName: `${IMPORT_PREFIX}iOS and iPadOS ADE Enrollment Profile`,
      description: "Corporate-owned iOS and iPadOS Automated Device Enrollment profile",
      subtype: "iOS/iPadOS ADE",
    };
    const macosAde = {
      displayName: `${IMPORT_PREFIX}macOS ADE Enrollment Profile`,
      description: "Corporate-owned macOS Automated Device Enrollment profile",
      subtype: "macOS ADE",
    };
    const windowsAutopilot = {
      displayName: `${IMPORT_PREFIX}Default Autopilot Deployment Profile`,
      description: "User Driven Azure AD Join with Standard User",
      subtype: "Autopilot",
    };

    expect(platformMatchesItem("ios", iosAde, "enrollment")).toBe(true);
    expect(platformMatchesItem("macos", iosAde, "enrollment")).toBe(false);
    expect(platformMatchesItem("windows", iosAde, "enrollment")).toBe(false);

    expect(platformMatchesItem("macos", macosAde, "enrollment")).toBe(true);
    expect(platformMatchesItem("ios", macosAde, "enrollment")).toBe(false);
    expect(platformMatchesItem("windows", macosAde, "enrollment")).toBe(false);

    expect(platformMatchesItem("ios", windowsAutopilot, "enrollment")).toBe(false);
    expect(platformMatchesItem("macos", windowsAutopilot, "enrollment")).toBe(false);
  });
});
