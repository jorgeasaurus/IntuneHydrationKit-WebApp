import { useCallback, useRef, useState } from "react";
import type { TaskCategory } from "@/types/hydration";
import {
  fetchOIBManifest,
  fetchDynamicGroups,
  fetchStaticGroups,
  fetchFilters,
  fetchCompliancePolicies,
  fetchConditionalAccessPolicies,
  fetchAppProtectionPolicies,
  fetchEnrollmentProfiles,
  fetchNotificationTemplates,
  fetchAppleUpdatePolicies,
  fetchRemediationTemplates,
  fetchSecurityBaselinePolicies,
  fetchEndpointPrivilegeManagementPolicies,
  fetchMaintenanceWindowPolicies,
  fetchWindowsUpdatePolicies,
  fetchCloudPkiTemplates,
  fetchCISBaselineManifest,
  type OIBManifest,
  type CISBaselineManifest,
} from "@/lib/templates/loader";
import { WINDOWS_QUALITY_UPDATE_POLICY_TYPE } from "@/lib/templates/windowsUpdateTypes";
import {
  appendHelpNote,
  ESP_USERLESS_DEVICE_NOTE,
  isEspEnrollmentProfile,
  isMdeSecurityBaseline,
  isOibPolicyOverlappingMdeBaseline,
  MDE_BASELINE_ASSIGNMENT_WARNING,
} from "@/templates/assignmentHelp";
import type { CategoryItem } from "@/components/wizard/targetSelectionModel";
import { getWin32AppTemplates } from "@/templates";

async function fetchCategoryData(category: TaskCategory): Promise<CategoryItem[]> {
  switch (category) {
    case "groups": {
      const [dynamic, static_] = await Promise.all([fetchDynamicGroups(), fetchStaticGroups()]);
      return [...dynamic, ...static_].map(g => ({
        displayName: g.displayName,
        description: g.description,
        subtype: g.membershipRule ? "Dynamic" : "Static",
      }));
    }
    case "filters": {
      const filters = await fetchFilters();
      return filters.map(f => ({
        displayName: f.displayName,
        description: f.description,
        subtype: f.platform,
      }));
    }
    case "compliance": {
      const policies = await fetchCompliancePolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype:
          p["@odata.type"]?.replace("#microsoft.graph.", "").replace("CompliancePolicy", "") ||
          String(p.platforms || p.technologies || ""),
      }));
    }
    case "conditionalAccess": {
      const policies = await fetchConditionalAccessPolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        subtype: "CA Policy",
      }));
    }
    case "appProtection": {
      const policies = await fetchAppProtectionPolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype: p["@odata.type"]?.includes("ios") ? "iOS" : "Android",
      }));
    }
    case "enrollment": {
      const profiles = await fetchEnrollmentProfiles();
      return (profiles as Array<{ displayName?: string; name?: string; description?: string; "@odata.type"?: string }>).map(p => ({
        displayName: p.displayName || p.name || "Unknown Profile",
        description: isEspEnrollmentProfile(p)
          ? appendHelpNote(p.description ?? "", ESP_USERLESS_DEVICE_NOTE)
          : p.description,
        subtype: "Autopilot",
      }));
    }
    case "notification": {
      const templates = await fetchNotificationTemplates();
      return templates.map(t => ({
        displayName: t.displayName,
        description: t.localizedMessages?.map((message) => message.subject).join(", "),
        subtype: "Compliance notification",
      }));
    }
    case "appleUpdates": {
      const policies = await fetchAppleUpdatePolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype: p.platforms === "iOS" ? "iOS/iPadOS" : p.platforms,
      }));
    }
    case "remediations": {
      const templates = await fetchRemediationTemplates();
      return templates.map(t => ({
        displayName: t.displayName,
        description: t.description,
        subtype: "Remediation",
      }));
    }
    case "securityBaselines": {
      const policies = await fetchSecurityBaselinePolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: isMdeSecurityBaseline(`${p.displayName} ${p.name ?? ""}`)
          ? appendHelpNote(p.description ?? "", MDE_BASELINE_ASSIGNMENT_WARNING)
          : p.description,
        subtype: "Windows",
      }));
    }
    case "endpointPrivilegeManagement": {
      const policies = await fetchEndpointPrivilegeManagementPolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype: "Windows",
      }));
    }
    case "maintenanceWindows": {
      const policies = await fetchMaintenanceWindowPolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype: "Windows",
      }));
    }
    case "windowsUpdates": {
      const policies = await fetchWindowsUpdatePolicies();
      return policies.map(p => ({
        displayName: p.displayName,
        description: p.description,
        subtype: p["@odata.type"] === WINDOWS_QUALITY_UPDATE_POLICY_TYPE ? "Quality update" : "Feature update",
      }));
    }
    case "cloudPki": {
      const templates = await fetchCloudPkiTemplates();
      return templates.map(t => ({
        displayName: t.displayName,
        description: t.description,
        subtype:
          t._cloudPkiKind === "RootCA"
            ? "Root CA"
            : t._cloudPkiKind === "IssuingCA"
              ? "Issuing CA"
              : t._cloudPkiKind === "TrustedRoot"
                ? `${t._cloudPkiFolder} - Trusted certificate`
                : `${t._cloudPkiFolder} - SCEP`,
      }));
    }
    case "win32Apps":
      return getWin32AppTemplates().map((app) => ({
        displayName: app.displayName,
        description: `${app.publisher} ${app.version}`,
        subtype: "Windows",
        ...(app.optIn ? { optIn: true } : {}),
      }));
    default:
      return [];
  }
}

function baselineManifestItems(manifest: OIBManifest): CategoryItem[] {
  return manifest.files.map(f => ({
    displayName: f.path,
    description: isOibPolicyOverlappingMdeBaseline(`${f.path} ${f.displayName}`, f.platform)
      ? appendHelpNote(f.displayName, MDE_BASELINE_ASSIGNMENT_WARNING)
      : f.displayName,
    subtype: `${f.platform} - ${f.policyType || "Config"}`,
  }));
}

export function useTargetSelectionData() {
  const [expandedCategories, setExpandedCategories] = useState<Set<TaskCategory>>(new Set());
  const [loadingCategories, setLoadingCategories] = useState<Set<TaskCategory>>(new Set());
  const [categoryItems, setCategoryItems] = useState<Record<string, CategoryItem[]>>({});
  const [baselineManifest, setBaselineManifest] = useState<OIBManifest | null>(null);
  const [cisManifest, setCISManifest] = useState<CISBaselineManifest | null>(null);
  const [cisLoading, setCISLoading] = useState(false);

  const ensureCategoryItems = useCallback(async (category: TaskCategory): Promise<CategoryItem[]> => {
    const loadedItems = categoryItems[category];
    if (loadedItems) {
      return loadedItems;
    }

    if (loadingCategories.has(category)) {
      return [];
    }

    setLoadingCategories(prev => new Set(prev).add(category));
    try {
      if (category === "baseline") {
        const manifest = await fetchOIBManifest();
        setBaselineManifest(manifest);
        const items = manifest ? baselineManifestItems(manifest) : [];
        setCategoryItems(prev => ({ ...prev, baseline: items }));
        return items;
      }

      const items = await fetchCategoryData(category);
      setCategoryItems(prev => ({ ...prev, [category]: items }));
      return items;
    } catch (error) {
      console.error(`Error loading ${category} items:`, error);
      return [];
    } finally {
      setLoadingCategories(prev => {
        const next = new Set(prev);
        next.delete(category);
        return next;
      });
    }
  }, [categoryItems, loadingCategories]);

  const ensureBaselineManifest = useCallback(async (): Promise<OIBManifest | null> => {
    if (baselineManifest) {
      return baselineManifest;
    }

    setLoadingCategories(prev => new Set(prev).add("baseline"));
    try {
      const manifest = await fetchOIBManifest();
      setBaselineManifest(manifest);
      if (manifest) {
        setCategoryItems(prev => ({ ...prev, baseline: baselineManifestItems(manifest) }));
      }
      return manifest;
    } finally {
      setLoadingCategories(prev => {
        const next = new Set(prev);
        next.delete("baseline");
        return next;
      });
    }
  }, [baselineManifest]);

  // A caller that asks while the manifest loads gets the same request, not null.
  const cisRequest = useRef<Promise<CISBaselineManifest | null> | null>(null);
  const ensureCISManifest = useCallback((): Promise<CISBaselineManifest | null> => {
    if (cisManifest) {
      return Promise.resolve(cisManifest);
    }

    if (!cisRequest.current) {
      setCISLoading(true);
      cisRequest.current = fetchCISBaselineManifest()
        .then((manifest) => {
          setCISManifest(manifest);
          return manifest;
        })
        .finally(() => {
          cisRequest.current = null;
          setCISLoading(false);
        });
    }
    return cisRequest.current;
  }, [cisManifest]);

  const ensureAllCategoryItems = useCallback(async (
    categories: TaskCategory[]
  ): Promise<Record<string, CategoryItem[]>> => {
    const categoryItemsToSelect: Record<string, CategoryItem[]> = { ...categoryItems };
    const categoriesToLoad = categories.filter(
      category => category !== "baseline" && category !== "cisBaseline" && !categoryItemsToSelect[category]
    );

    const loadedEntries = await Promise.all(
      categoriesToLoad.map(async category => [category, await fetchCategoryData(category)] as const)
    );
    const loadedCategoryItems = Object.fromEntries(loadedEntries);
    Object.assign(categoryItemsToSelect, loadedCategoryItems);

    if (loadedEntries.length > 0) {
      setCategoryItems(prev => ({ ...prev, ...loadedCategoryItems }));
    }

    return categoryItemsToSelect;
  }, [categoryItems]);

  return {
    expandedCategories,
    setExpandedCategories,
    loadingCategories,
    categoryItems,
    setCategoryItems,
    baselineManifest,
    cisManifest,
    cisLoading,
    ensureCategoryItems,
    ensureBaselineManifest,
    ensureCISManifest,
    ensureAllCategoryItems,
  };
}
