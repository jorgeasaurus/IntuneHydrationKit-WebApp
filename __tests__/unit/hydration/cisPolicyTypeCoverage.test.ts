import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectCISPolicyType } from "@/lib/hydration/policyDetection";
import type { CISPolicyType } from "@/lib/hydration/types";
import { listFiles, PUBLIC_DIR, readJsonFile, REPO_ROOT } from "@/scripts/lib/templateCatalog";

// The CIS create path has a branch for each of these types. A new CISPolicyType member does not compile here.
const HANDLED_TYPES: Record<CISPolicyType, true> = {
  SettingsCatalog: true,
  V2Compliance: true,
  V1Compliance: true,
  DeviceConfiguration: true,
  GroupPolicyConfiguration: true,
  SecurityIntent: true,
  DriverUpdateProfiles: true,
};

const CIS_DIR = path.join(PUBLIC_DIR, "CISIntuneBaselines");

describe("CIS policy type coverage", () => {
  it("gives every bundled CIS template a policy type that the create path handles", () => {
    const manifest = readJsonFile(path.join(CIS_DIR, "manifest.json")) as { files: Array<{ path: string }> };
    expect(manifest.files.length).toBeGreaterThan(0);

    const unhandled = manifest.files
      .map((file) => ({ path: file.path, type: detectCISPolicyType(readJsonFile(path.join(CIS_DIR, file.path))) }))
      .filter((entry) => !Object.hasOwn(HANDLED_TYPES, entry.type));

    expect(unhandled).toEqual([]);
  });

  it("has no \"Unsupported\" policy type in lib/ or scripts/", () => {
    const sources: string[] = ["lib", "scripts"]
      .flatMap((dir) => listFiles(path.join(REPO_ROOT, dir), REPO_ROOT))
      .filter((file: string) => /\.[jt]sx?$/.test(file));
    expect(sources).toContain("lib/hydration/types.ts");

    const hits = sources.filter((file) => readFileSync(path.join(REPO_ROOT, file), "utf8").includes('"Unsupported"'));
    expect(hits).toEqual([]);
  });
});
