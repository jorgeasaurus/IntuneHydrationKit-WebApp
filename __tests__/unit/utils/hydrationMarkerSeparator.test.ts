import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HYDRATION_MARKER,
  HYDRATION_MARKER_LEGACY,
  addHydrationMarker,
  hasHydrationMarker,
  normalizeHydrationMarkerSeparator,
} from "@/lib/utils/hydrationMarker";
import { listFiles, REPO_ROOT } from "@/scripts/lib/templateCatalog";

const SOURCE_DIRECTORIES = ["lib", "app", "components", "scripts"] as const;
const SOURCE_FILE_PATTERN = /\.(?:[jt]sx?|[cm]js)$/;
const PLAIN_SPACE_MARKER_PATTERN = /`[^`]*(?<! -)[ \t]+\$\{HYDRATION_MARKER\}/;

// Microsoft Graph rejects hyphens in Autopilot deployment profile descriptions with HTTP 400 BadRequest
// (enforced by assertNoHyphen in lib/graph/enrollment.ts).
const KNOWN_SPACE_SEPARATOR_ALLOWLIST: Readonly<Record<string, string>> = {
  "lib/graph/compliance.ts:177": "Known follow-up: createCompliancePolicy fallback separator",
  "lib/graph/enrollment.ts:31": "Known follow-up: addEnrollmentHydrationMarker (Autopilot profiles forbid hyphens)",
  "lib/graph/filters.ts:26": "Known follow-up: createFilter fallback separator",
  "lib/templates/loader.ts:152": "Known follow-up: fetchDynamicGroups template description separator",
  "lib/templates/loader.ts:172": "Known follow-up: fetchStaticGroups template description separator",
  "lib/templates/loader.ts:193": "Known follow-up: fetchFilters template description separator",
  "lib/templates/loader.ts:216": "Known follow-up: fetchCompliancePolicies template description separator",
  "lib/templates/loader.ts:262": "Known follow-up: fetchAppProtectionPolicies template description separator",
  "lib/templates/loader.ts:287": "Known follow-up: fetchEnrollmentProfiles template description separator (Autopilot profiles forbid hyphens)",
  "lib/templates/loader.ts:457": "Known follow-up: transformOIBPolicy template description separator",
  "lib/templates/loader.ts:653": "Known follow-up: transformCISPolicy template description separator",
};

describe("hydration marker separator rule", () => {
  it("recognizes old space-separated, new hyphen-separated, and legacy markers", () => {
    expect(hasHydrationMarker(`d ${HYDRATION_MARKER}`)).toBe(true);
    expect(hasHydrationMarker(`d - ${HYDRATION_MARKER}`)).toBe(true);
    expect(hasHydrationMarker(`d ${HYDRATION_MARKER_LEGACY}`)).toBe(true);
    expect(hasHydrationMarker(`d - ${HYDRATION_MARKER_LEGACY}`)).toBe(true);
    expect(hasHydrationMarker(HYDRATION_MARKER)).toBe(true);
    expect(hasHydrationMarker("Description without marker")).toBe(false);
  });

  it("formats non-empty descriptions with the shared hyphen separator and leaves empty ones bare", () => {
    expect(addHydrationMarker("Group description")).toBe(`Group description - ${HYDRATION_MARKER}`);
    expect(addHydrationMarker("")).toBe(HYDRATION_MARKER);
    expect(addHydrationMarker(undefined)).toBe(HYDRATION_MARKER);
  });

  it("normalizes only a trailing plain space before the current marker", () => {
    expect(
      normalizeHydrationMarkerSeparator(`Autopilot device preparation assignment group ${HYDRATION_MARKER}`)
    ).toBe(`Autopilot device preparation assignment group - ${HYDRATION_MARKER}`);
    expect(
      normalizeHydrationMarkerSeparator(`Group - with hyphen ${HYDRATION_MARKER}`)
    ).toBe(`Group - with hyphen - ${HYDRATION_MARKER}`);
    expect(
      normalizeHydrationMarkerSeparator(`Already hyphenated - ${HYDRATION_MARKER}`)
    ).toBe(`Already hyphenated - ${HYDRATION_MARKER}`);
    expect(normalizeHydrationMarkerSeparator("Unmarked description")).toBe(
      `Unmarked description - ${HYDRATION_MARKER}`
    );
    expect(normalizeHydrationMarkerSeparator("")).toBe(HYDRATION_MARKER);
    expect(normalizeHydrationMarkerSeparator(undefined)).toBe(HYDRATION_MARKER);
    expect(normalizeHydrationMarkerSeparator(HYDRATION_MARKER)).toBe(HYDRATION_MARKER);
    expect(normalizeHydrationMarkerSeparator(` ${HYDRATION_MARKER}`)).toBe(` ${HYDRATION_MARKER}`);
    expect(normalizeHydrationMarkerSeparator(`Prefix ${HYDRATION_MARKER} suffix`)).toBe(
      `Prefix ${HYDRATION_MARKER} suffix`
    );
    expect(normalizeHydrationMarkerSeparator(`Legacy ${HYDRATION_MARKER_LEGACY}`)).toBe(
      `Legacy ${HYDRATION_MARKER_LEGACY}`
    );
  });

  it("has no new plain-space separator before ${HYDRATION_MARKER} in source files", () => {
    const sources: string[] = SOURCE_DIRECTORIES
      .flatMap((dir) => listFiles(path.join(REPO_ROOT, dir), REPO_ROOT))
      .filter((file: string) => SOURCE_FILE_PATTERN.test(file))
      .sort();

    expect(sources).toContain("lib/graph/groups.ts");
    expect(sources.some((file) => file.startsWith("app/"))).toBe(true);
    expect(sources.some((file) => file.startsWith("components/"))).toBe(true);
    expect(sources.some((file) => file.startsWith("scripts/"))).toBe(true);

    const hits: string[] = [];
    for (const file of sources) {
      const lines = readFileSync(path.join(REPO_ROOT, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (PLAIN_SPACE_MARKER_PATTERN.test(line)) {
          hits.push(`${file}:${index + 1}`);
        }
      });
    }

    expect(hits).toEqual(Object.keys(KNOWN_SPACE_SEPARATOR_ALLOWLIST));
  });
});
