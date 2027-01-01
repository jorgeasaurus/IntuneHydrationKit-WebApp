import { useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { TaskCategory } from "@/types/hydration";
import {
  baselineFileMatchesPlatform,
  cisFileMatchesPlatform,
  getBaselinePolicyPathsForPlatforms,
  getDefaultSelectableItems,
  getBaselinePolicyPathsMatchingSearch,
  getCISPolicyPathsForPlatforms,
  getCISPolicyPathsMatchingSearch,
  getMatchingTargets,
  PLATFORM_CATEGORIES,
  platformMatchesItem,
  TARGETS,
  type CategoryItem,
  type OSPlatformFilterId,
} from "@/components/wizard/targetSelectionModel";
import {
  collectSearchAdditions,
  filterSelectionAfterPlatformRemoval,
  getSelectableNamesForPlatforms,
  mergeSelectionAdditions,
  removeSearchMatchesFromCategories,
  subtractSet,
} from "@/components/wizard/targetSelectionHelpers";
import type { CISBaselineManifest, OIBManifest } from "@/lib/templates/loader";

interface UseTargetSelectionBulkActionsOptions {
  searchQuery: string;
  targets: TaskCategory[];
  categoryItems: Record<string, CategoryItem[]>;
  selectedItems: Record<string, Set<string>>;
  baselineManifest: OIBManifest | null;
  cisManifest: CISBaselineManifest | null;
  cisLoading: boolean;
  setTargets: Dispatch<SetStateAction<TaskCategory[]>>;
  setExpandedCategories: Dispatch<SetStateAction<Set<TaskCategory>>>;
  setSelectedItems: Dispatch<SetStateAction<Record<string, Set<string>>>>;
  setSelectedCISPolicies: Dispatch<SetStateAction<Set<string>>>;
  ensureCategoryItems: (category: TaskCategory) => Promise<CategoryItem[]>;
  ensureBaselineManifest: () => Promise<OIBManifest | null>;
  ensureCISManifest: () => Promise<CISBaselineManifest | null>;
  ensureAllCategoryItems: (categories: TaskCategory[]) => Promise<Record<string, CategoryItem[]>>;
  /** Start an async selection change. The check is false when a profile apply or Deselect All replaced the selection. */
  startSelectionUpdate: () => () => boolean;
  /** Cancel pending async selection loads when a user clears the selection. */
  invalidatePendingSelectionUpdates: () => void;
}

function selectAllMatchingSearch(
  options: UseTargetSelectionBulkActionsOptions,
  search: string
): void {
  const matchingTargetIds = getMatchingTargets(
    TARGETS,
    search,
    options.categoryItems,
    options.baselineManifest,
    options.cisManifest
  ).map((target) => target.id);
  const matchingTargetIdSet = new Set<TaskCategory>(matchingTargetIds);

  options.setTargets((prev) => [...new Set([...prev, ...matchingTargetIds])]);
  options.setExpandedCategories((prev) => new Set([...prev, ...matchingTargetIds]));

  const additions = collectSearchAdditions(options.categoryItems, search);
  if (options.baselineManifest && matchingTargetIdSet.has("baseline")) {
    const manifestMatches = getBaselinePolicyPathsMatchingSearch(options.baselineManifest.files, search);
    additions.baseline = [...new Set([...(additions.baseline ?? []), ...manifestMatches])];
  }
  if (Object.keys(additions).length > 0) {
    options.setSelectedItems((prev) => mergeSelectionAdditions(prev, additions));
  }

  if (options.cisManifest && matchingTargetIdSet.has("cisBaseline")) {
    const matchingCIS = getCISPolicyPathsMatchingSearch(options.cisManifest.files, search);
    options.setSelectedCISPolicies((prev) => new Set([...prev, ...matchingCIS]));
  }
}

interface PlatformSelectionBatch {
  categories: TaskCategory[];
  regularAndBaseline: Record<string, string[]>;
  cisPolicies: string[] | null;
}

function collectPlatformSelectionBatch(
  categories: readonly TaskCategory[],
  allCategoryItems: Record<string, CategoryItem[]>,
  platforms: readonly OSPlatformFilterId[],
  baselineManifest: OIBManifest | null,
  cisManifest: CISBaselineManifest | null
): PlatformSelectionBatch {
  const categorySet = new Set<TaskCategory>(categories);
  const enabled: TaskCategory[] = [];
  const regularAndBaseline: Record<string, string[]> = {};

  for (const category of categories) {
    if (category === "baseline" || category === "cisBaseline") continue;
    const matchingNames = getSelectableNamesForPlatforms(
      allCategoryItems[category] ?? [],
      category,
      platforms
    );
    if (matchingNames.length > 0) {
      enabled.push(category);
      regularAndBaseline[category] = matchingNames;
    }
  }

  if (baselineManifest && categorySet.has("baseline")) {
    const matchingBaseline = getBaselinePolicyPathsForPlatforms(baselineManifest.files, [...platforms]);
    if (matchingBaseline.length > 0) {
      enabled.push("baseline");
      regularAndBaseline.baseline = matchingBaseline;
    }
  }

  let cisPolicies: string[] | null = null;
  if (cisManifest && categorySet.has("cisBaseline")) {
    const matchingCIS = getCISPolicyPathsForPlatforms(cisManifest.files, [...platforms]);
    if (matchingCIS.length > 0) {
      enabled.push("cisBaseline");
      cisPolicies = matchingCIS;
    }
  }

  return { categories: enabled, regularAndBaseline, cisPolicies };
}

async function selectAllForPlatforms(
  options: UseTargetSelectionBulkActionsOptions,
  platforms: OSPlatformFilterId[],
  isCurrent: () => boolean
): Promise<void> {
  const allPlatformCategories = new Set<TaskCategory>();
  platforms.forEach((platform) =>
    PLATFORM_CATEGORIES[platform].forEach((category) => allPlatformCategories.add(category))
  );

  const categoryList = [...allPlatformCategories];
  const { allCategoryItems, loadedBaselineManifest, loadedCISManifest } =
    await loadPlatformCatalogs(options, categoryList, true);
  if (!isCurrent()) return;

  const batch = collectPlatformSelectionBatch(
    categoryList,
    allCategoryItems,
    platforms,
    loadedBaselineManifest,
    loadedCISManifest
  );

  const newSelected: Record<string, Set<string>> = {};
  for (const [category, names] of Object.entries(batch.regularAndBaseline)) {
    newSelected[category] = new Set(names);
  }
  if (batch.cisPolicies) {
    options.setSelectedCISPolicies(new Set(batch.cisPolicies));
  }

  options.setTargets(batch.categories);
  options.setExpandedCategories(new Set(batch.categories));
  options.setSelectedItems(newSelected);
}

async function selectAllUnfiltered(
  options: UseTargetSelectionBulkActionsOptions,
  isCurrent: () => boolean
): Promise<void> {
  const allTargetIds = TARGETS.map((target) => target.id);
  options.setTargets(allTargetIds);
  options.setExpandedCategories(new Set(allTargetIds));

  const categoryItemsToSelect = await options.ensureAllCategoryItems(allTargetIds);
  if (!isCurrent()) return;
  const newSelected: Record<string, Set<string>> = {};
  for (const [category, items] of Object.entries(categoryItemsToSelect)) {
    // Opt-in items (WinGet catalog apps) are not part of Select All.
    newSelected[category] = new Set(getDefaultSelectableItems(items).map((item) => item.displayName));
  }
  options.setSelectedItems((prev) => ({ ...prev, ...newSelected }));

  const manifest = options.baselineManifest || (await options.ensureBaselineManifest());
  if (!isCurrent()) return;
  if (manifest) {
    options.setSelectedItems((prev) => ({
      ...prev,
      baseline: new Set(manifest.files.map((file) => file.path)),
    }));
  }

  const cis = options.cisLoading
    ? options.cisManifest
    : options.cisManifest || (await options.ensureCISManifest());
  if (!isCurrent()) return;
  if (cis) {
    options.setSelectedCISPolicies(new Set(cis.files.map((file) => file.path)));
  }
}

function deselectAllMatchingSearch(
  options: UseTargetSelectionBulkActionsOptions,
  search: string
): void {
  const newSelected = removeSearchMatchesFromCategories(
    options.categoryItems,
    options.selectedItems,
    search
  );
  if (options.baselineManifest) {
    const matchingPolicySet = new Set(
      getBaselinePolicyPathsMatchingSearch(options.baselineManifest.files, search)
    );
    const baselineAfterCategoryPass = newSelected.baseline ?? options.selectedItems.baseline;
    newSelected.baseline = subtractSet(baselineAfterCategoryPass, matchingPolicySet);
  }
  options.setSelectedItems((prev) => ({ ...prev, ...newSelected }));

  if (options.cisManifest) {
    const matchingCISSet = new Set(
      getCISPolicyPathsMatchingSearch(options.cisManifest.files, search)
    );
    options.setSelectedCISPolicies((prev) => subtractSet(prev, matchingCISSet));
  }
}

async function loadPlatformCatalogs(
  options: UseTargetSelectionBulkActionsOptions,
  platformCategories: readonly TaskCategory[],
  reuseLoaded = false
) {
  const platformCategorySet = new Set<TaskCategory>(platformCategories);
  const loadableCategories = platformCategories.filter(
    (category) => category !== "baseline" && category !== "cisBaseline"
  );
  const loadedEntries = await Promise.all(
    loadableCategories.map(async (category) => [
      category,
      reuseLoaded && options.categoryItems[category]
        ? options.categoryItems[category]
        : await options.ensureCategoryItems(category),
    ] as const)
  );

  const allCategoryItems: Record<string, CategoryItem[]> = { ...options.categoryItems };
  for (const [category, items] of loadedEntries) {
    if (items.length > 0) allCategoryItems[category] = items;
  }

  const loadedBaselineManifest = platformCategorySet.has("baseline")
    ? options.baselineManifest || (await options.ensureBaselineManifest())
    : options.baselineManifest;
  const loadedCISManifest = platformCategorySet.has("cisBaseline")
    ? options.cisManifest || (await options.ensureCISManifest())
    : options.cisManifest;

  return { allCategoryItems, loadedBaselineManifest, loadedCISManifest };
}

async function applyAddedPlatformFilter(
  options: UseTargetSelectionBulkActionsOptions,
  platformId: OSPlatformFilterId,
  isCurrent: () => boolean,
  isPlatformStillActive: () => boolean
): Promise<void> {
  const platformCategories = PLATFORM_CATEGORIES[platformId];
  const { allCategoryItems, loadedBaselineManifest, loadedCISManifest } =
    await loadPlatformCatalogs(options, platformCategories);
  if (!isCurrent() || !isPlatformStillActive()) return;

  const batch = collectPlatformSelectionBatch(
    platformCategories,
    allCategoryItems,
    [platformId],
    loadedBaselineManifest,
    loadedCISManifest
  );

  const targetSet = new Set(options.targets);
  const categoriesToEnable = batch.categories.filter((category) => !targetSet.has(category));

  if (batch.cisPolicies) {
    const cisAdditions = batch.cisPolicies;
    options.setSelectedCISPolicies((prev) => new Set([...prev, ...cisAdditions]));
  }

  if (categoriesToEnable.length > 0) {
    options.setTargets((prev) => [...new Set([...prev, ...categoriesToEnable])]);
    options.setExpandedCategories((prev) => new Set([...prev, ...categoriesToEnable]));
  }

  if (Object.keys(batch.regularAndBaseline).length > 0) {
    options.setSelectedItems((prev) => mergeSelectionAdditions(prev, batch.regularAndBaseline));
  }
}

function applyRemovedPlatformFilter(
  options: UseTargetSelectionBulkActionsOptions,
  platformId: OSPlatformFilterId,
  remainingPlatforms: OSPlatformFilterId[]
): void {
  const newSelectedItems: Record<string, Set<string>> = {};

  for (const [cat, items] of Object.entries(options.categoryItems)) {
    const category = cat as TaskCategory;
    const current = options.selectedItems[category];
    if (!current) continue;

    const itemsByName = new Map(items.map((item) => [item.displayName, item]));
    newSelectedItems[category] = filterSelectionAfterPlatformRemoval(
      current,
      itemsByName,
      (item, platform) => platformMatchesItem(platform, item, category),
      platformId,
      remainingPlatforms
    );
  }

  if (options.baselineManifest && options.selectedItems.baseline) {
    const baselineFilesByPath = new Map(
      options.baselineManifest.files.map((file) => [file.path, file])
    );
    newSelectedItems.baseline = filterSelectionAfterPlatformRemoval(
      options.selectedItems.baseline,
      baselineFilesByPath,
      baselineFileMatchesPlatform,
      platformId,
      remainingPlatforms
    );
  }

  if (options.cisManifest) {
    const cisFilesByPath = new Map(options.cisManifest.files.map((file) => [file.path, file]));
    options.setSelectedCISPolicies((prev) =>
      filterSelectionAfterPlatformRemoval(
        prev,
        cisFilesByPath,
        cisFileMatchesPlatform,
        platformId,
        remainingPlatforms
      )
    );
  }

  options.setSelectedItems((prev) => ({ ...prev, ...newSelectedItems }));
}

export function useTargetSelectionBulkActions(options: UseTargetSelectionBulkActionsOptions) {
  const [selectedPlatformFilters, setSelectedPlatformFilters] = useState<Set<string>>(new Set());
  const activePlatformFiltersRef = useRef<Set<string>>(new Set());

  const handleSelectAll = async () => {
    const isCurrent = options.startSelectionUpdate();
    const search = options.searchQuery.toLowerCase().trim();

    if (search) {
      selectAllMatchingSearch(options, search);
      return;
    }

    if (selectedPlatformFilters.size > 0) {
      await selectAllForPlatforms(
        options,
        [...selectedPlatformFilters] as OSPlatformFilterId[],
        isCurrent
      );
      return;
    }

    await selectAllUnfiltered(options, isCurrent);
  };

  const handleDeselectAll = () => {
    options.invalidatePendingSelectionUpdates();
    const search = options.searchQuery.toLowerCase().trim();

    if (search) {
      deselectAllMatchingSearch(options, search);
      return;
    }

    options.setTargets([]);
    options.setExpandedCategories(new Set());
    options.setSelectedItems({});
    options.setSelectedCISPolicies(new Set());
  };

  const togglePlatformFilter = async (platformId: OSPlatformFilterId) => {
    const isCurrent = options.startSelectionUpdate();
    const isCurrentlySelected = activePlatformFiltersRef.current.has(platformId);
    const nextPlatformFilters = new Set(activePlatformFiltersRef.current);
    if (isCurrentlySelected) {
      nextPlatformFilters.delete(platformId);
    } else {
      nextPlatformFilters.add(platformId);
    }
    activePlatformFiltersRef.current = nextPlatformFilters;
    setSelectedPlatformFilters(nextPlatformFilters);

    if (!isCurrentlySelected) {
      await applyAddedPlatformFilter(
        options,
        platformId,
        isCurrent,
        () => activePlatformFiltersRef.current.has(platformId)
      );
      return;
    }

    applyRemovedPlatformFilter(
      options,
      platformId,
      [...nextPlatformFilters] as OSPlatformFilterId[]
    );
  };

  return {
    selectedPlatformFilters,
    handleSelectAll,
    handleDeselectAll,
    togglePlatformFilter,
  };
}
