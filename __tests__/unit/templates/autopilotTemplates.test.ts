import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { GraphClient } from "@/lib/graph/client";
import { createEnrollmentProfile, type AutopilotDeploymentProfile } from "@/lib/graph/enrollment";
import { IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";

const ENROLLMENT_DIR = path.join(process.cwd(), "public/IntuneTemplates/Enrollment");

const autopilotTemplates = readdirSync(ENROLLMENT_DIR)
  .filter((file) => file.endsWith(".json"))
  .map((file) => ({
    file,
    template: JSON.parse(readFileSync(path.join(ENROLLMENT_DIR, file), "utf8").replace(/^﻿/, "")) as Record<string, unknown>,
  }))
  .filter(({ template }) => String(template["@odata.type"] ?? "").includes("WindowsAutopilotDeploymentProfile"));

describe("shipped Autopilot deployment profile templates", () => {
  it("include the user-driven and the self-deploy profile", () => {
    expect(autopilotTemplates.map(({ file }) => file)).toEqual(
      expect.arrayContaining(["Windows-Autopilot-Profile.json", "Windows-Self-Deploy-Autopilot-Profile.json"])
    );
  });

  // Graph answers 400 BadRequest to a hyphen in either field.
  it.each(autopilotTemplates)("$file has no hyphen in displayName or description", ({ template }) => {
    expect(String(template.displayName)).not.toContain("-");
    expect(String(template.description ?? "")).not.toContain("-");
  });

  it.each(autopilotTemplates)("$file is posted under the default prefix", async ({ template }) => {
    const post = vi.fn().mockResolvedValue({ id: "created" });

    await createEnrollmentProfile(
      { post } as unknown as GraphClient,
      { ...template, displayName: `${IMPORT_PREFIX}${template.displayName}` } as unknown as AutopilotDeploymentProfile
    );

    expect(post).toHaveBeenCalledTimes(1);
  });
});
