/**
 * The tenant that an offline smoke run starts from: objects that a strict run must never treat as
 * its own. Per object type: a kit object named "[IHD] X" with the marker, bare "X" with and
 * without the marker, and look-alikes of the smoke name that differ in case (when the tag has a
 * letter) or by a leading space. The same shapes as the W2 and W2b hostile-tenant tests, for
 * templates of every slice. Nothing here is smoke-named, so after a create and a delete the
 * tenant must be unchanged.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { detectCISPolicyType } from "@/lib/hydration/policyDetection";
import type { CISPolicyType } from "@/lib/hydration/types";
import { HYDRATION_MARKER, IMPORT_PREFIX } from "@/lib/utils/hydrationMarker";
import {
  AUTOPILOT_BRANDING_WIN32_APP,
  SEVEN_ZIP_WIN32_APP,
  WINGET_CATALOG_WIN32_APPS,
  type Win32AppTemplate,
} from "@/templates/win32Apps";
import type { FakeGraphTenant } from "./fakeGraph";
import { isSmokeNamed } from "./results";

const MARKED = `Seeded - ${HYDRATION_MARKER}`;
const WIN32 = "#microsoft.graph.win32LobApp";
const DEFAULT_SUFFIX = ` - ${IMPORT_PREFIX.trimEnd()}`;

function readPublicJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(process.cwd(), "public", relativePath), "utf8").replace(/^﻿/, ""));
}

export interface CISSampleTemplate {
  /** Path in public/CISIntuneBaselines, the selection key of a CIS task. */
  path: string;
  name: string;
  policyType: CISPolicyType;
}

/** The first CIS template of each policy type, in manifest order. */
export function getCISSampleTemplates(): CISSampleTemplate[] {
  const { files } = readPublicJson("CISIntuneBaselines/manifest.json") as { files: Array<{ path: string; displayName: string }> };
  const samples = new Map<CISPolicyType, CISSampleTemplate>();
  for (const file of files) {
    const policy = readPublicJson(`CISIntuneBaselines/${file.path}`);
    const policyType = detectCISPolicyType(policy);
    if (!samples.has(policyType)) {
      samples.set(policyType, { path: file.path, name: String(policy.name || policy.displayName || file.displayName), policyType });
    }
  }
  return [...samples.values()];
}

/** The name of the first Windows Settings Catalog template of the OpenIntuneBaseline. */
function firstBaselineSettingsCatalogName(): string {
  const { files } = readPublicJson("IntuneTemplates/OpenIntuneBaseline/manifest.json") as { files: Array<{ path: string; displayName: string }> };
  const file = files.find((entry) => entry.path.startsWith("WINDOWS/") && entry.path.includes("/SettingsCatalog/"));
  if (!file) throw new Error("No Windows Settings Catalog template in the OpenIntuneBaseline manifest");
  const policy = readPublicJson(`IntuneTemplates/OpenIntuneBaseline/${file.path}`);
  return String(policy.name || policy.displayName || file.displayName);
}

const CIS_COLLECTIONS: Partial<Record<CISPolicyType, { collection: string; nameKey: "name" | "displayName" }>> = {
  SettingsCatalog: { collection: "/deviceManagement/configurationPolicies", nameKey: "name" },
  V2Compliance: { collection: "/deviceManagement/compliancePolicies", nameKey: "name" },
  V1Compliance: { collection: "/deviceManagement/deviceCompliancePolicies", nameKey: "displayName" },
  DeviceConfiguration: { collection: "/deviceManagement/deviceConfigurations", nameKey: "displayName" },
  GroupPolicyConfiguration: { collection: "/deviceManagement/groupPolicyConfigurations", nameKey: "displayName" },
  DriverUpdateProfiles: { collection: "/deviceManagement/windowsDriverUpdateProfiles", nameKey: "displayName" },
  SecurityIntent: { collection: "/deviceManagement/intents", nameKey: "displayName" },
};

/** The tag with the case of every letter swapped ("[smoke-web]" → "[SMOKE-WEB]"), or undefined for a tag without a letter. */
function swapCase(tag: string): string | undefined {
  const swapped = [...tag].map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase())).join("");
  return swapped === tag ? undefined : swapped;
}

/**
 * Seed the hostile objects for a run with this prefix, for example "[smoke-web] ". Throws when a
 * seeded object is smoke-named for the run's tag: the run could take it for its own.
 */
export function seedHostileTenant(fake: FakeGraphTenant, prefix: string): void {
  const tag = prefix.trimEnd();
  const variant = swapCase(tag);
  /** The seed that `build` makes with the case variant of the tag, or none for a tag without a letter. */
  const ifVariant = <T>(build: (caseVariant: string) => T): T[] => (variant ? [build(variant)] : []);
  const lookAlikes = (name: string, nameKey: "displayName" | "name" = "displayName", extra: Record<string, unknown> = {}) => [
    { ...extra, [nameKey]: `${IMPORT_PREFIX}${name}`, description: MARKED },
    { ...extra, [nameKey]: name, description: MARKED },
    { ...extra, [nameKey]: name, description: "Made by hand" },
    ...ifVariant((caseVariant) => ({ ...extra, [nameKey]: `${caseVariant} ${name}`, description: MARKED })),
    { ...extra, [nameKey]: ` ${prefix}${name}`, description: MARKED },
  ];
  const v1Compliance = { "@odata.type": "#microsoft.graph.windows10CompliancePolicy" };

  fake.seed("/groups", [
    ...lookAlikes("Intune - Windows Devices"),
    ...lookAlikes("Intune - Assignment Ring Pilot Users"),
    { displayName: "Entra - All Users", description: MARKED },
  ]);
  fake.seed("/deviceManagement/assignmentFilters", lookAlikes("Windows - Dell Devices"));
  fake.seed("/deviceManagement/deviceCompliancePolicies", [
    ...lookAlikes("Windows Custom Compliance", "displayName", v1Compliance),
    ...lookAlikes("Windows Compliance Policy", "displayName", v1Compliance),
  ]);
  fake.seed("/deviceManagement/compliancePolicies", lookAlikes("Linux Compliance", "name", { technologies: "linuxMdm" }));
  fake.seed("/deviceManagement/deviceComplianceScripts", [
    { displayName: "Windows Custom Compliance Script", description: "Made by hand" },
    { displayName: "Windows Custom Compliance Script", description: MARKED },
    { displayName: `${IMPORT_PREFIX}Windows Custom Compliance Script`, description: MARKED },
    ...ifVariant((caseVariant) => ({ displayName: `${caseVariant} Windows Custom Compliance Script`, description: MARKED })),
  ]);
  fake.seed("/deviceAppManagement/iosManagedAppProtections", lookAlikes("iOS App Protection"));
  fake.seed("/deviceAppManagement/androidManagedAppProtections", lookAlikes("Android App Protection Policy"));
  fake.seed("/identity/conditionalAccess/policies", [
    { displayName: "Block legacy authentication", state: "disabled" },
    { displayName: `${IMPORT_PREFIX}Block legacy authentication`, state: "disabled" },
    { displayName: `Block legacy authentication [${HYDRATION_MARKER}]`, state: "disabled" },
    ...ifVariant((caseVariant) => ({ displayName: `${caseVariant} Block legacy authentication`, state: "disabled" })),
    { displayName: ` ${prefix}Block legacy authentication`, state: "disabled" },
    { displayName: `${IMPORT_PREFIX}Require multifactor authentication for admins`, state: "enabled" },
  ]);
  fake.seed("/deviceManagement/windowsAutopilotDeploymentProfiles", [
    ...lookAlikes("Default Autopilot Deployment Profile"),
    { displayName: `${IMPORT_PREFIX}- Default Autopilot Deployment Profile`, description: MARKED },
  ]);
  fake.seed(
    "/deviceManagement/deviceEnrollmentConfigurations",
    lookAlikes("Intune Default Enrollment Status Page", "displayName", {
      "@odata.type": "#microsoft.graph.windows10EnrollmentCompletionPageConfiguration",
    })
  );
  fake.seed("/deviceManagement/configurationPolicies", [
    ...lookAlikes("Windows Autopilot device preparation - User Driven", "name", { technologies: "enrollment" }),
    ...lookAlikes(firstBaselineSettingsCatalogName(), "name", { technologies: "mdm" }),
  ]);
  fake.seed("/deviceManagement/notificationMessageTemplates", [
    { displayName: "First Alert" },
    { displayName: `${IMPORT_PREFIX}First Alert` },
    ...ifVariant((caseVariant) => ({ displayName: `${caseVariant} First Alert` })),
    { displayName: ` ${prefix}First Alert` },
  ]);
  for (const sample of getCISSampleTemplates()) {
    const target = CIS_COLLECTIONS[sample.policyType];
    if (target) fake.seed(target.collection, lookAlikes(sample.name, target.nameKey));
  }

  const apps = (template: Win32AppTemplate) => {
    const base = template.displayName.slice(0, -DEFAULT_SUFFIX.length);
    const app = (displayName: string, notes = template.notes) => ({ "@odata.type": WIN32, displayName, description: MARKED, notes });
    return [
      app(`${base}${DEFAULT_SUFFIX}`),
      app(`${IMPORT_PREFIX}${base}`),
      app(base),
      app(base, "Made by hand"),
      ...ifVariant((caseVariant) => app(`${base} - ${caseVariant}`)),
      app(` ${prefix}${base}`),
      app(`${base} - ${tag} `),
    ];
  };
  fake.seed("/deviceAppManagement/mobileApps", [
    ...[SEVEN_ZIP_WIN32_APP, AUTOPILOT_BRANDING_WIN32_APP, WINGET_CATALOG_WIN32_APPS[0]].flatMap(apps),
    { "@odata.type": WIN32, displayName: `7-Zip${DEFAULT_SUFFIX}`, ...SEVEN_ZIP_WIN32_APP.legacyOwnership },
  ]);

  const seeded = fake.seededIds();
  const smokeNamed = Object.values(fake.objects)
    .flat()
    .filter((object) => seeded.has(object.id))
    .map((object) => object.displayName ?? object.name)
    .filter((name) => typeof name === "string" && isSmokeNamed(name, tag));
  if (smokeNamed.length > 0) throw new Error(`The hostile tenant for ${tag} holds smoke-named objects: ${smokeNamed.join(", ")}`);
}
