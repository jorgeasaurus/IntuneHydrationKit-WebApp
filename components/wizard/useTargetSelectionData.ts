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
  type CloudPkiTemplate,
  type OIBManifest,
  type CISBaselineManifest,
} from "@/lib/templates/loader";
import { WINDOWS_QUALITY_UPDATE_POLICY_TYPE } from "@/lib/templates/windowsUpdateTypes";
import type { CategoryItem } from "@/components/wizard/targetSelectionModel";
import { getWin32AppTemplates } from "@/templates";

function toCategoryItem(
  displayName: string,
  subtype: string,
  description?: string,
  optIn?: boolean
): CategoryItem {
  return {
    displayName,
    ...(description !== undefined ? { description } : {}),
    subtype,
    ...(optIn ? { optIn: true } : {}),
  };
}

function getEnrollmentSubtype(odataType: string | undefined): string {
  if (odataType?.includes("depIOS")) return "iOS/iPadOS ADE";
  if (odataType?.includes("depMacOS")) return "macOS ADE";
  return "Autopilot";
}

function getCloudPkiSubtype(template: CloudPkiTemplate): string {
  if (template._cloudPkiKind === "RootCA") return "Root CA";
  if (template._cloudPkiKind === "IssuingCA") return "Issuing CA";
  if (template._cloudPkiKind === "TrustedRoot") {
    return `${template._cloudPkiFolder} - Trusted certificate`;
  }
  return `${template._cloudPkiFolder} - SCEP`;
}

async function fetchSettingsCatalogItems(
  loader: () => Promise<Array<{ displayName: string; description: string }>>,
  subtype: string
): Promise<CategoryItem[]> {
  const policies = await loader();
  return policies.map((policy) => toCategoryItem(policy.displayName, subtype, policy.description));
}

const CATEGORY_DATA_LOADERS: Partial<Record<TaskCategory, () => Promise<CategoryItem[]>>> = {
  groups: async () => {
    const [dynamic, static_] = await Promise.all([fetchDynamicGroups(), fetchStaticGroups()]);
    return [...dynamic, ...static_].map((group) =>
      toCategoryItem(group.displayName, group.membershipRule ? "Dynamic" : "Static", group.description)
    );
  },
  filters: async () => {
    const filters = await fetchFilters();
    return filters.map((filter) => toCategoryItem(filter.displayName, filter.platform, filter.description));
  },
  compliance: async () => {
    const policies = await fetchCompliancePolicies();
    return policies.map((policy) =>
      toCategoryItem(
        policy.displayName,
        policy["@odata.type"]?.replace("#microsoft.graph.", "").replace("CompliancePolicy", "") ||
          String(policy.platforms || policy.technologies || ""),
        policy.description
      )
    );
  },
  conditionalAccess: async () => {
    const policies = await fetchConditionalAccessPolicies();
    return policies.map((policy) => toCategoryItem(policy.displayName, "CA Policy"));
  },
  appProtection: async () => {
    const policies = await fetchAppProtectionPolicies();
    return policies.map((policy) =>
      toCategoryItem(
        policy.displayName,
        policy["@odata.type"]?.includes("ios") ? "iOS" : "Android",
        policy.description
      )
    );
  },
  enrollment: async () => {
    const profiles = (await fetchEnrollmentProfiles()) as Array<{
      displayName?: string;
      name?: string;
      description?: string;
      "@odata.type"?: string;
    }>;
    return profiles.map((profile) =>
      toCategoryItem(
        profile.displayName || profile.name || "Unknown Profile",
        getEnrollmentSubtype(profile["@odata.type"]),
        profile.description
      )
    );
  },
  notification: async () => {
    const templates = await fetchNotificationTemplates();
    return templates.map((template) =>
      toCategoryItem(
        template.displayName,
        "Compliance notification",
        template.localizedMessages?.map((message) => message.subject).join(", ")
      )
    );
  },
  appleUpdates: async () => {
    const policies = await fetchAppleUpdatePolicies();
    return policies.map((policy) =>
      toCategoryItem(
        policy.displayName,
        policy.platforms === "iOS" ? "iOS/iPadOS" : policy.platforms,
        policy.description
      )
    );
  },
  remediations: () => fetchSettingsCatalogItems(fetchRemediationTemplates, "Remediation"),
  securityBaselines: () => fetchSettingsCatalogItems(fetchSecurityBaselinePolicies, "Windows"),
  endpointPrivilegeManagement: () =>
    fetchSettingsCatalogItems(fetchEndpointPrivilegeManagementPolicies, "Windows"),
  maintenanceWindows: () => fetchSettingsCatalogItems(fetchMaintenanceWindowPolicies, "Windows"),
  windowsUpdates: async () => {
    const policies = await fetchWindowsUpdatePolicies();
    return policies.map((policy) =>
      toCategoryItem(
        policy.displayName,
        policy["@odata.type"] === WINDOWS_QUALITY_UPDATE_POLICY_TYPE
          ? "Quality update"
          : "Feature update",
        policy.description
      )
    );
  },
  cloudPki: async () => {
    const templates = await fetchCloudPkiTemplates();
    return templates.map((template) =>
      toCategoryItem(template.displayName, getCloudPkiSubtype(template), template.description)
    );
  },
  win32Apps: async () =>
    getWin32AppTemplates().map((app) =>
      toCategoryItem(app.displayName, "Windows", `${app.publisher} ${app.version}`, app.optIn)
    ),
};

async function fetchCategoryData(category: TaskCategory): Promise<CategoryItem[]> {
  const loader = CATEGORY_DATA_LOADERS[category];
  return loader ? loader() : [];
}

function baselineManifestItems(manifest: OIBManifest): CategoryItem[] {
  return manifest.files.map((file) => ({
    displayName: file.path,
    description: file.displayName,
    subtype: `${file.platform} - ${file.policyType || "Config"}`,
  }));
}

function useCisManifestLoader() {
  const [cisManifest, setCISManifest] = useState<CISBaselineManifest | null>(null);
  const [cisLoading, setCISLoading] = useState(false);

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

  return { cisManifest, cisLoading, ensureCISManifest };
}

function removeCategoryFromSet(category: TaskCategory) {
  return (prev: Set<TaskCategory>) => {
    const next = new Set(prev);
    next.delete(category);
    return next;
  };
}

export function useTargetSelectionData() {
  const [expandedCategories, setExpandedCategories] = useState<Set<TaskCategory>>(new Set());
  const [loadingCategories, setLoadingCategories] = useState<Set<TaskCategory>>(new Set());
  const [categoryItems, setCategoryItems] = useState<Record<string, CategoryItem[]>>({});
  const [baselineManifest, setBaselineManifest] = useState<OIBManifest | null>(null);
  const { cisManifest, cisLoading, ensureCISManifest } = useCisManifestLoader();

  const ensureCategoryItems = useCallback(async (category: TaskCategory): Promise<CategoryItem[]> => {
    const loadedItems = categoryItems[category];
    if (loadedItems) return loadedItems;
    if (loadingCategories.has(category)) return [];

    setLoadingCategories((prev) => new Set(prev).add(category));
    try {
      if (category === "baseline") {
        const manifest = await fetchOIBManifest();
        setBaselineManifest(manifest);
        const items = manifest ? baselineManifestItems(manifest) : [];
        setCategoryItems((prev) => ({ ...prev, baseline: items }));
        return items;
      }

      const items = await fetchCategoryData(category);
      setCategoryItems((prev) => ({ ...prev, [category]: items }));
      return items;
    } catch (error) {
      console.error(`Error loading ${category} items:`, error);
      return [];
    } finally {
      setLoadingCategories(removeCategoryFromSet(category));
    }
  }, [categoryItems, loadingCategories]);

  const ensureBaselineManifest = useCallback(async (): Promise<OIBManifest | null> => {
    if (baselineManifest) return baselineManifest;

    setLoadingCategories((prev) => new Set(prev).add("baseline"));
    try {
      const manifest = await fetchOIBManifest();
      setBaselineManifest(manifest);
      if (manifest) {
        setCategoryItems((prev) => ({ ...prev, baseline: baselineManifestItems(manifest) }));
      }
      return manifest;
    } finally {
      setLoadingCategories(removeCategoryFromSet("baseline"));
    }
  }, [baselineManifest]);

  const ensureAllCategoryItems = useCallback(async (
    categories: TaskCategory[]
  ): Promise<Record<string, CategoryItem[]>> => {
    const categoryItemsToSelect: Record<string, CategoryItem[]> = { ...categoryItems };
    const categoriesToLoad = categories.filter(
      (category) =>
        category !== "baseline" && category !== "cisBaseline" && !categoryItemsToSelect[category]
    );

    const loadedEntries = await Promise.all(
      categoriesToLoad.map(async (category) => [category, await fetchCategoryData(category)] as const)
    );
    const loadedCategoryItems = Object.fromEntries(loadedEntries);
    Object.assign(categoryItemsToSelect, loadedCategoryItems);

    if (loadedEntries.length > 0) {
      setCategoryItems((prev) => ({ ...prev, ...loadedCategoryItems }));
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
