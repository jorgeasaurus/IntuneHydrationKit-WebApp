// @vitest-environment node
/**
 * The web app and the IntuneHydrationKit PowerShell module must offer the same things.
 * templates/generated/moduleContract.json is the module side (written by `npm run sync:templates`).
 * templates/moduleParity.json is the mapping and the list of intentional differences.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CLOUD_PKI_SCOPES, REQUIRED_SCOPES } from "@/lib/auth/msalConfig";
import moduleContract from "@/templates/generated/moduleContract.json";
import moduleParity from "@/templates/moduleParity.json";
import { TASK_CATEGORIES } from "@/types/hydration";
import {
  CLOUD_PKI_GRAPH_SCOPES,
  CLOUD_PKI_SERVICE_PLANS,
  CONDITIONAL_ACCESS_SERVICE_PLANS,
  DEFENDER_FOR_ENDPOINT_SERVICE_PLANS,
  ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS,
  ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS,
  INTUNE_SERVICE_PLANS,
  PREMIUM_P2_SERVICE_PLANS,
  REQUIRED_GRAPH_SCOPES,
  WINDOWS_DRIVER_UPDATE_SERVICE_PLANS,
  WINDOWS_REMEDIATION_SERVICE_PLANS,
  WINDOWS_AUTOPATCH_SERVICE_PLANS,
} from "@/types/prerequisites";

const FIX = "Change the code, or record the difference with a reason in templates/moduleParity.json.";
const differences = moduleParity.intentionalDifferences;
const mapping: Record<string, string[]> = moduleParity.taskCategoryToImportKeys;
const moduleOnlyImportKeys: string[] = differences.moduleOnlyImportKeys;
const webAppOnlyTaskCategories: string[] = differences.webAppOnlyTaskCategories;
const moduleOnlyGraphScopes: string[] = differences.moduleOnlyGraphScopes;
const webAppOnlyGraphScopes: string[] = differences.webAppOnlyGraphScopes;

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

describe("task categories and module import keys", () => {
  it("maps every web app task category to a module import key", () => {
    const unmapped = TASK_CATEGORIES.filter(
      (category) => !mapping[category]?.length && !webAppOnlyTaskCategories.includes(category)
    );

    expect(unmapped, `Task categories with no module import key: ${unmapped.join(", ")}. ${FIX}`).toEqual([]);
  });

  it("maps every module import key to a web app task category", () => {
    const mapped = new Set(Object.values(mapping).flat());
    const unmapped = moduleContract.importKeys.filter(
      (importKey) => !mapped.has(importKey) && !moduleOnlyImportKeys.includes(importKey)
    );

    expect(unmapped, `Module import keys that the web app does not offer: ${unmapped.join(", ")}. ${FIX}`).toEqual([]);
  });

  it("names only task categories and import keys that exist", () => {
    const unknownCategories = [...Object.keys(mapping), ...webAppOnlyTaskCategories].filter(
      (category) => !(TASK_CATEGORIES as readonly string[]).includes(category)
    );
    const unknownImportKeys = [...Object.values(mapping).flat(), ...moduleOnlyImportKeys].filter(
      (importKey) => !moduleContract.importKeys.includes(importKey)
    );

    expect(unknownCategories, `Not in TASK_CATEGORIES: ${unknownCategories.join(", ")}. Remove them from templates/moduleParity.json.`).toEqual([]);
    expect(unknownImportKeys, `Not a module import key at the pinned commit: ${unknownImportKeys.join(", ")}. Remove them from templates/moduleParity.json.`).toEqual([]);
  });

  it("maps each module import key to one task category only", () => {
    const importKeys = Object.values(mapping).flat();
    expect(new Set(importKeys).size).toBe(importKeys.length);
  });
});

describe("Graph scopes", () => {
  const expected = sorted([
    ...moduleContract.graphScopes.filter((scope) => !moduleOnlyGraphScopes.includes(scope)),
    ...webAppOnlyGraphScopes,
  ]);

  it.each([
    ["REQUIRED_SCOPES (lib/auth/msalConfig.ts)", REQUIRED_SCOPES],
    ["REQUIRED_GRAPH_SCOPES (types/prerequisites.ts)", REQUIRED_GRAPH_SCOPES],
  ])("%s equal Get-HydrationGraphScopes in the module", (name, scopes) => {
    expect(
      sorted(scopes),
      `${name} differs from the module (Get-HydrationGraphScopes at the pinned commit). ${FIX}`
    ).toEqual(expected);
  });

  it("keeps DeviceManagementCloudCA.ReadWrite.All as a Cloud PKI workload-only scope", () => {
    expect(CLOUD_PKI_SCOPES).toEqual(["DeviceManagementCloudCA.ReadWrite.All"]);
    expect(CLOUD_PKI_GRAPH_SCOPES).toEqual(["DeviceManagementCloudCA.ReadWrite.All"]);
    expect(REQUIRED_SCOPES).not.toContain("DeviceManagementCloudCA.ReadWrite.All");
  });
});

describe("intentional differences", () => {
  it("give a reason for every entry", () => {
    for (const feature of [...differences.moduleOnlyFeatures, ...differences.webAppOnlyFeatures]) {
      expect(feature.reason.length, `"${feature.name}" has no reason`).toBeGreaterThan(10);
    }
  });

  it("name web app features that still exist", () => {
    const gone = differences.webAppOnlyFeatures.filter((feature) => !existsSync(path.join(process.cwd(), feature.path)));

    expect(gone.map((feature) => feature.name), "Remove these entries from templates/moduleParity.json or correct their path").toEqual([]);
  });
});

describe("license service plan parity with the PowerShell module", () => {
  it("matches Test-IntunePrerequisites.ps1 Intune service plans without Entra ID P1/P2", () => {
    expect(sorted(INTUNE_SERVICE_PLANS)).toEqual(["EMSPREMIUM", "INTUNE_A", "INTUNE_EDU", "INTUNE_SMBIZ"]);
    expect(INTUNE_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
    expect(INTUNE_SERVICE_PLANS).not.toContain("AAD_PREMIUM_P2");
  });

  it("matches Get-PremiumP2ServicePlans.ps1 without non-P2 Defender add-ons", () => {
    expect(sorted(PREMIUM_P2_SERVICE_PLANS)).toEqual(
      sorted([
        "AAD_PREMIUM_P2",
        "SPE_E5",
        "SPE_E5_GOV",
        "M365_E5",
        "SPE_E5_USGOV_GCCHIGH",
        "INFORMATION_PROTECTION_COMPLIANCE",
        "M365_E5_SUITE_COMPONENTS",
        "M365EDU_A5_FACULTY",
        "M365EDU_A5_STUDENT",
        "EMSPREMIUM",
        "EMS",
        "IDENTITY_THREAT_PROTECTION",
      ])
    );
    expect(PREMIUM_P2_SERVICE_PLANS).not.toContain("ADALLOM_S_STANDALONE");
    expect(PREMIUM_P2_SERVICE_PLANS).not.toContain("ATA");
  });

  it("matches Test-WindowsRemediationLicense.ps1 Windows Remediations service plans", () => {
    expect(sorted(WINDOWS_REMEDIATION_SERVICE_PLANS)).toEqual(
      sorted([
        "WIN10_PRO_ENT_SUB",
        "WIN10_ENT_E3",
        "WIN10_ENT_E5",
        "WIN_ENT_E3",
        "WIN_ENT_E5",
        "WIN10_ENT_A3_GOV",
        "WIN10_ENT_A5_GOV",
        "WINE5_GCC_COMPAT",
        "WIN10_EDU_A3",
        "WIN10_EDU_A5",
        "WIN10_VDA_E3",
        "WIN10_VDA_E5",
        "SPE_E3",
        "SPE_E5",
        "SPE_F1",
        "SPE_E3_GOV",
        "SPE_E5_GOV",
        "SPE_E3_RPA1",
        "SPE_E3_USGOV_GCCHIGH",
        "SPE_E5_USGOV_GCCHIGH",
        "M365_E3",
        "M365_E5",
        "M365_F3",
        "M365EDU_A3_FACULTY",
        "M365EDU_A3_STUDENT",
        "M365EDU_A5_FACULTY",
        "M365EDU_A5_STUDENT",
      ])
    );
    // Business Premium, standalone Intune, and Entra ID do not include Windows Enterprise rights.
    expect(WINDOWS_REMEDIATION_SERVICE_PLANS).not.toContain("SPB");
    expect(WINDOWS_REMEDIATION_SERVICE_PLANS).not.toContain("INTUNE_A");
    expect(WINDOWS_REMEDIATION_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
  });

  it("matches Test-WindowsAutopatchLicense.ps1 Windows Autopatch service plans", () => {
    expect(sorted(WINDOWS_AUTOPATCH_SERVICE_PLANS)).toEqual(
      sorted([
        "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",
        "WIN10_PRO_ENT_SUB",
        "WIN10_ENT_A3_GOV",
        "WIN10_ENT_A5_GOV",
        "WINE5_GCC_COMPAT",
        "WIN10_ENT_F3",
        "WINBIZ",
        "SPB",
        "SMB_BUSINESS_PREMIUM",
        "O365_BUSINESS_PREMIUM",
        "WIN10_VDA_E3",
        "WIN10_VDA_E5",
        "SPE_E3",
        "SPE_E5",
        "SPE_E3_GOV",
        "SPE_E5_GOV",
        "SPE_E3_RPA1",
        "SPE_E3_USGOV_GCCHIGH",
        "SPE_E5_USGOV_GCCHIGH",
        "M365_E3",
        "M365_E5",
        "SPE_F1",
        "M365_F3",
        "M365EDU_A3_FACULTY",
        "M365EDU_A3_STUDENT",
        "M365EDU_A5_FACULTY",
        "M365EDU_A5_STUDENT",
        "CPC_E_2C_4GB_64GB",
        "CPC_E_2C_8GB_128GB",
        "CPC_E_4C_16GB_128GB",
        "CPC_E_4C_16GB_256GB",
        "CPC_E_8C_32GB_128GB",
        "CPC_E_8C_32GB_256GB",
        "CPC_E_8C_32GB_512GB",
      ])
    );
    // Standalone Intune and Entra ID do not include a Windows Autopatch entitlement.
    expect(WINDOWS_AUTOPATCH_SERVICE_PLANS).not.toContain("INTUNE_A");
    expect(WINDOWS_AUTOPATCH_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
  });

  it("matches Test-WindowsDriverUpdateLicense.ps1 driver update service plans", () => {
    expect(sorted(WINDOWS_DRIVER_UPDATE_SERVICE_PLANS)).toEqual(
      sorted([
        "WINDOWSUPDATEFORBUSINESS_DEPLOYMENTSERVICE",
        "WIN10_PRO_ENT_SUB",
        "WIN10_ENT_A3_GOV",
        "WIN10_ENT_A5_GOV",
        "WINE5_GCC_COMPAT",
        "WIN10_VDA_E3",
        "WIN10_VDA_E5",
        "WINDOWS_STORE",
        "SPE_E3",
        "SPE_E5",
        "SPE_E3_GOV",
        "SPE_E5_GOV",
        "SPE_E3_RPA1",
        "M365_E3",
        "M365_E5",
        "M365EDU_A3_FACULTY",
        "M365EDU_A3_STUDENT",
        "M365EDU_A5_FACULTY",
        "M365EDU_A5_STUDENT",
        "SPE_E3_USGOV_GCCHIGH",
        "SPE_E5_USGOV_GCCHIGH",
        "SPB",
        "SMB_BUSINESS_PREMIUM",
        "O365_BUSINESS_PREMIUM",
        "CPC_E_2C_4GB_64GB",
        "CPC_E_2C_8GB_128GB",
        "CPC_E_4C_16GB_128GB",
        "CPC_E_4C_16GB_256GB",
        "CPC_E_8C_32GB_128GB",
        "CPC_E_8C_32GB_256GB",
        "CPC_E_8C_32GB_512GB",
        "INTUNE_SUITE",
      ])
    );
  });

  it("matches Test-EndpointPrivilegeManagementLicense.ps1 EPM service plans and SKU part numbers", () => {
    expect(sorted(ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS)).toEqual(["Intune-EPM"]);
    expect(sorted(ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS)).toEqual(
      sorted([
        "Microsoft_Intune_Suite",
        "SPE_E5",
        "SPE_E5_NOPSTNCONF",
        "SPE_E5_CALLINGMINUTES",
        "Microsoft_365_E5",
        "Microsoft_365_E5_(no_Teams)",
        "Microsoft_365_E5_without_Audio_Conferencing",
      ])
    );
    // Standalone Entra ID P1 and Intune Plan 1 do not include EPM rights.
    expect(ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS).not.toContain("INTUNE_A");
    expect(ENDPOINT_PRIVILEGE_MANAGEMENT_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
    expect(ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS).not.toContain("INTUNE_A");
    expect(ENDPOINT_PRIVILEGE_MANAGEMENT_SKU_PART_NUMBERS).not.toContain("AAD_PREMIUM");
  });

  it("matches Test-DefenderForEndpointLicense.ps1 Defender for Endpoint service plans", () => {
    expect(sorted(DEFENDER_FOR_ENDPOINT_SERVICE_PLANS)).toEqual(sorted(["WINDEFATP", "MDE_LITE", "MDE_SMB"]));
    // Standalone Entra ID P1 and Intune Plan 1 do not include Defender for Endpoint.
    expect(DEFENDER_FOR_ENDPOINT_SERVICE_PLANS).not.toContain("INTUNE_A");
    expect(DEFENDER_FOR_ENDPOINT_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
  });

  it("keeps Entra ID P1 and P2 in Conditional Access service plans", () => {
    expect(CONDITIONAL_ACCESS_SERVICE_PLANS).toContain("AAD_PREMIUM");
    expect(CONDITIONAL_ACCESS_SERVICE_PLANS).toContain("AAD_PREMIUM_P2");
  });

  it("matches Test-HydrationCloudPkiLicense.ps1 Cloud PKI service plans", () => {
    expect(sorted(CLOUD_PKI_SERVICE_PLANS)).toEqual(["CLOUD_PKI"]);
    expect(CLOUD_PKI_SERVICE_PLANS).not.toContain("INTUNE_A");
    expect(CLOUD_PKI_SERVICE_PLANS).not.toContain("AAD_PREMIUM");
  });
});
