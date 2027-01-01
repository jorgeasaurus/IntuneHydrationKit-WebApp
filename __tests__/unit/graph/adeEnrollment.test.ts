import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GraphClient } from "@/lib/graph/client";
import {
  createEnrollmentProfile,
  DEP_IOS_ODATA_TYPE,
  DEP_MACOS_ODATA_TYPE,
  enrollmentProfileExists,
  findEnrollmentProfileForDelete,
  getEnrollmentProfileType,
  listDepOnboardingSettings,
  type DepEnrollmentProfile,
} from "@/lib/graph/enrollment";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";

const ENROLLMENT_DIR = path.join(process.cwd(), "public/IntuneTemplates/Enrollment");
const TOKEN_FIELD = /^(token|secret|password|enrollmentToken|depToken)$/i;

function readTemplate(file: string): DepEnrollmentProfile {
  return JSON.parse(readFileSync(path.join(ENROLLMENT_DIR, file), "utf8").replace(/^\uFEFF/, "")) as DepEnrollmentProfile;
}

function makeDepProfile(overrides: Partial<DepEnrollmentProfile> = {}): DepEnrollmentProfile {
  return {
    "@odata.type": DEP_IOS_ODATA_TYPE,
    displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile",
    description: "Corporate-owned iOS ADE profile",
    isDefault: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Apple ADE enrollment templates", () => {
  it("ships the iOS/iPadOS and macOS profiles without token material", () => {
    const files = readdirSync(ENROLLMENT_DIR).filter((file) => file.includes("ADE"));
    expect(files.sort()).toEqual(["iOS-ADE-Enrollment-Profile.json", "macOS-ADE-Enrollment-Profile.json"]);

    const ios = readTemplate("iOS-ADE-Enrollment-Profile.json");
    const macos = readTemplate("macOS-ADE-Enrollment-Profile.json");
    expect(ios["@odata.type"]).toBe(DEP_IOS_ODATA_TYPE);
    expect(macos["@odata.type"]).toBe(DEP_MACOS_ODATA_TYPE);
    expect(ios.displayName).toBe("iOS and iPadOS ADE Enrollment Profile");
    expect(macos.displayName).toBe("macOS ADE Enrollment Profile");

    for (const template of [ios, macos]) {
      expect(Object.keys(template).some((key) => TOKEN_FIELD.test(key))).toBe(false);
      expect(JSON.stringify(template)).not.toMatch(/depOnboardingSettings|enrollmentToken/i);
    }
  });
});

describe("Apple ADE Graph operations", () => {
  it("keeps only token ids from depOnboardingSettings", async () => {
    const getCollection = vi.fn().mockResolvedValue([
      { id: "token-1", token: "secret-token-value", displayName: "ABM" },
      { displayName: "missing-id" },
    ]);

    await expect(listDepOnboardingSettings({ getCollection } as unknown as GraphClient)).resolves.toEqual([{ id: "token-1" }]);
    expect(getCollection).toHaveBeenCalledWith("/deviceManagement/depOnboardingSettings");
  });

  it("creates an ADE profile under the first token and does not mutate the template", async () => {
    const post = vi.fn().mockResolvedValue({ id: "ade-created" });
    const profile = makeDepProfile({ id: "template-id" });

    await expect(
      createEnrollmentProfile({ post } as unknown as GraphClient, profile, "token-1")
    ).resolves.toMatchObject({ id: "ade-created" });

    expect(post).toHaveBeenCalledWith(
      "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles",
      expect.objectContaining({
        "@odata.type": DEP_IOS_ODATA_TYPE,
        displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile",
        description: `Corporate-owned iOS ADE profile ${HYDRATION_MARKER}`,
      })
    );
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("id");
    expect(profile.id).toBe("template-id");
  });

  it("matches an existing ADE profile by name and odata type across tokens", async () => {
    const getCollection = vi.fn(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [{ id: "macos-1", displayName: "[IHD] Shared ADE", "@odata.type": DEP_MACOS_ODATA_TYPE }];
      }
      if (url === "/deviceManagement/depOnboardingSettings/token-2/enrollmentProfiles") {
        return [{ id: "ios-1", displayName: "[IHD] Shared ADE", "@odata.type": DEP_IOS_ODATA_TYPE }];
      }
      return [];
    });
    const client = { getCollection } as unknown as GraphClient;
    const tokens = [{ id: "token-1" }, { id: "token-2" }];

    await expect(
      enrollmentProfileExists(client, makeDepProfile({ displayName: "[IHD] Shared ADE" }), tokens)
    ).resolves.toBe(true);
    await expect(
      enrollmentProfileExists(
        client,
        makeDepProfile({ displayName: "[IHD] Shared ADE", "@odata.type": DEP_MACOS_ODATA_TYPE }),
        tokens
      )
    ).resolves.toBe(true);
    await expect(
      enrollmentProfileExists(client, makeDepProfile({ displayName: "[IHD] Missing ADE" }), tokens)
    ).resolves.toBe(false);
  });

  it("finds an ADE profile for delete under its token and reports no Graph assignments", async () => {
    const getCollection = vi.fn(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1", token: "secret" }];
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [
          {
            id: "ios-1",
            displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile",
            description: HYDRATION_MARKER,
            "@odata.type": DEP_IOS_ODATA_TYPE,
          },
        ];
      }
      return [];
    });

    await expect(
      findEnrollmentProfileForDelete(
        { getCollection } as unknown as GraphClient,
        "[IHD] iOS and iPadOS ADE Enrollment Profile",
        "depIos"
      )
    ).resolves.toMatchObject({
      id: "ios-1",
      basePath: "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles",
      hasAssignments: false,
    });
  });

  it("detects ADE profile types", () => {
    expect(getEnrollmentProfileType(makeDepProfile())).toBe("depIos");
    expect(getEnrollmentProfileType(makeDepProfile({ "@odata.type": DEP_MACOS_ODATA_TYPE }))).toBe("depMacos");
  });

  it("does not select an ADE profile for delete when @odata.type is missing or belongs to the other platform", async () => {
    const getCollection = vi.fn(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings") return [{ id: "token-1" }];
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [
          {
            id: "untyped-1",
            displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile",
            description: HYDRATION_MARKER,
          },
          {
            id: "macos-1",
            displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile",
            description: HYDRATION_MARKER,
            "@odata.type": DEP_MACOS_ODATA_TYPE,
          },
        ];
      }
      return [];
    });

    await expect(
      findEnrollmentProfileForDelete(
        { getCollection } as unknown as GraphClient,
        "[IHD] iOS and iPadOS ADE Enrollment Profile",
        "depIos"
      )
    ).resolves.toBeNull();
  });

  it("still treats an ADE profile without @odata.type as existing on create", async () => {
    const getCollection = vi.fn(async (url: string) => {
      if (url === "/deviceManagement/depOnboardingSettings/token-1/enrollmentProfiles") {
        return [{ id: "untyped-1", displayName: "[IHD] iOS and iPadOS ADE Enrollment Profile" }];
      }
      return [];
    });

    await expect(
      enrollmentProfileExists(
        { getCollection } as unknown as GraphClient,
        makeDepProfile(),
        [{ id: "token-1" }]
      )
    ).resolves.toBe(true);
  });
});
