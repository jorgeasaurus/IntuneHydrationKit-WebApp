import { useMemo, useState } from "react";
import type { TaskCategory, OIBPlatformId } from "@/types/hydration";
import { useWizardState } from "@/hooks/useWizardState";
import { TEMPLATE_METADATA } from "@/templates";
import {
  getBaselinePolicyPathsForPlatform,
  getCISPolicyPathsForCategory,
  getCISPolicyPathsForPlatforms,
  getMatchingItemNames,
  getMatchingTargets,
  TARGETS,
  type OSPlatformFilterId,
} from "@/components/wizard/targetSelectionModel";
import {
  areAllPathsSelected,
  areSomePathsSelected,
  getSelectableNamesForPlatforms,
  subtractSet,
  togglePolicyPathsInSet,
  toggleSetValue,
} from "@/components/wizard/targetSelectionHelpers";
import type {
  TargetSelectionActionsModel,
  TargetSelectionViewModel,
} from "@/components/wizard/targetSelectionTypes";
import { useTargetSelectionBulkActions } from "@/components/wizard/useTargetSelectionBulkActions";
import { useTargetSelectionData } from "@/components/wizard/useTargetSelectionData";
import { useScopeProfileSelection } from "@/components/wizard/useScopeProfileSelection";
import { useTargetSelectionPersistence } from "@/components/wizard/useTargetSelectionPersistence";
import { useTargetSelectionState } from "@/components/wizard/useTargetSelectionState";

type SelectionState = ReturnType<typeof useTargetSelectionState>;
type SelectionData = ReturnType<typeof useTargetSelectionData>;
type BulkActions = ReturnType<typeof useTargetSelectionBulkActions>;

async function selectDefaultItemsForCategory(
  category: TaskCategory,
  selectionState: SelectionState,
  data: SelectionData,
  selectedPlatformFilters: ReadonlySet<string>
): Promise<void> {
  const isCurrent = selectionState.startSelectionUpdate();
  const platforms = [...selectedPlatformFilters] as OSPlatformFilterId[];

  if (category === "cisBaseline") {
    const manifest = await data.ensureCISManifest();
    if (!isCurrent() || !manifest || selectionState.selectedCISPolicies.size > 0) return;
    const paths =
      platforms.length > 0
        ? getCISPolicyPathsForPlatforms(manifest.files, platforms)
        : manifest.files.map((file) => file.path);
    selectionState.setSelectedCISPolicies(new Set(paths));
    return;
  }

  const items = await data.ensureCategoryItems(category);
  if (!isCurrent()) return;
  const currentSelection = selectionState.selectedItems[category];
  if (currentSelection && currentSelection.size > 0) return;

  const defaultNames = getSelectableNamesForPlatforms(items, category, platforms);
  selectionState.setSelectedItems((prev) => ({
    ...prev,
    [category]: new Set(defaultNames),
  }));
}

function getCategoryTotalCount(data: SelectionData, category: TaskCategory): number {
  if (category === "cisBaseline") {
    return data.cisManifest?.totalFiles || TEMPLATE_METADATA.cisBaseline?.count || 0;
  }
  if (category === "baseline" && data.baselineManifest) {
    return data.baselineManifest.totalFiles;
  }
  if (data.categoryItems[category]?.length) {
    return data.categoryItems[category].length;
  }
  const meta = TEMPLATE_METADATA[category as keyof typeof TEMPLATE_METADATA];
  return meta?.count || 0;
}

function buildPolicyGroupActions(selectionState: SelectionState, data: SelectionData) {
  const getCISPaths = (categoryFolder: string) =>
    data.cisManifest ? getCISPolicyPathsForCategory(data.cisManifest.files, categoryFolder) : null;
  const getBaselinePaths = (platform: OIBPlatformId) =>
    data.baselineManifest
      ? getBaselinePolicyPathsForPlatform(data.baselineManifest.files, platform)
      : null;

  return {
    selectAllCIS: () => {
      if (data.cisManifest) {
        selectionState.setSelectedCISPolicies(new Set(data.cisManifest.files.map((file) => file.path)));
      }
    },
    deselectAllCIS: () => selectionState.setSelectedCISPolicies(new Set()),
    toggleCISCategoryExpanded: selectionState.toggleCISCategoryExpanded,
    toggleCISCategoryPolicies: (categoryFolder: string) => {
      const paths = getCISPaths(categoryFolder);
      if (paths) selectionState.setSelectedCISPolicies((prev) => togglePolicyPathsInSet(prev, paths));
    },
    toggleCISPolicy: selectionState.toggleCISPolicy,
    isCISCategoryFullySelected: (categoryFolder: string) => {
      const paths = getCISPaths(categoryFolder);
      return paths ? areAllPathsSelected(selectionState.selectedCISPolicies, paths) : false;
    },
    isCISCategoryPartiallySelected: (categoryFolder: string) => {
      const paths = getCISPaths(categoryFolder);
      return paths ? areSomePathsSelected(selectionState.selectedCISPolicies, paths) : false;
    },
    togglePlatformExpanded: selectionState.togglePlatformExpanded,
    togglePlatformPolicies: (platform: OIBPlatformId) => {
      const paths = getBaselinePaths(platform);
      if (!paths) return;
      selectionState.setSelectedItems((prev) => ({
        ...prev,
        baseline: togglePolicyPathsInSet(prev.baseline ?? new Set<string>(), paths),
      }));
    },
    isPlatformFullySelected: (platform: OIBPlatformId) => {
      const paths = getBaselinePaths(platform);
      return paths ? areAllPathsSelected(selectionState.selectedItems.baseline ?? new Set(), paths) : false;
    },
    isPlatformPartiallySelected: (platform: OIBPlatformId) => {
      const paths = getBaselinePaths(platform);
      return paths ? areSomePathsSelected(selectionState.selectedItems.baseline ?? new Set(), paths) : false;
    },
  };
}

function buildTargetSelectionActions(
  selectionState: SelectionState,
  data: SelectionData,
  bulkActions: BulkActions,
  normalizedSearch: string
): TargetSelectionActionsModel {
  const toggleCategoryExpanded = (category: TaskCategory) => {
    const isCurrentlyExpanded = data.expandedCategories.has(category);
    data.setExpandedCategories((prev) => toggleSetValue(prev, category));
    if (!isCurrentlyExpanded) {
      void selectDefaultItemsForCategory(
        category,
        selectionState,
        data,
        bulkActions.selectedPlatformFilters
      );
    }
  };

  const toggleTarget = (targetId: TaskCategory) => {
    if (selectionState.targets.includes(targetId)) {
      selectionState.removeTarget(targetId);
      data.setExpandedCategories((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
      return;
    }

    selectionState.setTargets((prev) => [...prev, targetId]);
    data.setExpandedCategories((prev) => new Set(prev).add(targetId));
    void selectDefaultItemsForCategory(
      targetId,
      selectionState,
      data,
      bulkActions.selectedPlatformFilters
    );
  };

  const selectAllInCategory = (category: TaskCategory) => {
    const items = data.categoryItems[category];
    if (!items) return;

    if (normalizedSearch) {
      const matchingNames = getMatchingItemNames(items, normalizedSearch);
      selectionState.setSelectedItems((prev) => ({
        ...prev,
        [category]: new Set([...(prev[category] ?? []), ...matchingNames]),
      }));
      return;
    }

    // The All button of a category is an explicit choice, so it selects opt-in items too
    // (WinGet catalog apps). Only the default selection, the page Select All, and a platform
    // filter leave them out.
    selectionState.setSelectedItems((prev) => ({
      ...prev,
      [category]: new Set(items.map((item) => item.displayName)),
    }));
  };

  const deselectAllInCategory = (category: TaskCategory) => {
    const items = data.categoryItems[category];
    if (normalizedSearch && items) {
      const matchingNameSet = new Set(getMatchingItemNames(items, normalizedSearch));
      selectionState.setSelectedItems((prev) => ({
        ...prev,
        [category]: subtractSet(prev[category], matchingNameSet),
      }));
      return;
    }
    selectionState.setSelectedItems((prev) => ({ ...prev, [category]: new Set() }));
  };

  return {
    selectAll: bulkActions.handleSelectAll,
    deselectAll: bulkActions.handleDeselectAll,
    toggleTarget,
    toggleCategoryExpanded,
    selectAllInCategory,
    deselectAllInCategory,
    ...buildPolicyGroupActions(selectionState, data),
    toggleItem: selectionState.toggleItem,
    setAutopilotBranding: selectionState.setAutopilotBranding,
    setWinGetVersion: selectionState.setWinGetVersion,
  };
}

function buildSelectionSummary(
  selectionState: SelectionState,
  data: SelectionData,
  selectedTargetSet: ReadonlySet<TaskCategory>,
  operationMode: ReturnType<typeof useWizardState>["state"]["operationMode"]
) {
  const getSelectedCount = (category: TaskCategory): number =>
    category === "cisBaseline"
      ? selectionState.selectedCISPolicies.size
      : selectionState.selectedItems[category]?.size || 0;
  const getTotalCount = (category: TaskCategory): number => getCategoryTotalCount(data, category);
  const totalSelectedCount = TARGETS.filter((target) => selectedTargetSet.has(target.id)).reduce(
    (sum, target) => sum + getSelectedCount(target.id),
    0
  );
  // A category that is still loading has no final selection yet. Continue stays disabled until
  // every selected category has loaded and has at least one selected item.
  const isValid =
    selectionState.targets.length > 0 &&
    selectionState.targets.every((target) =>
      target === "cisBaseline"
        ? !data.cisLoading && selectionState.selectedCISPolicies.size > 0
        : !data.loadingCategories.has(target) && (selectionState.selectedItems[target]?.size || 0) > 0
    );

  return {
    targets: selectionState.targets,
    selectedItems: selectionState.selectedItems,
    selectedCISPolicies: selectionState.selectedCISPolicies,
    totalSelectedCount,
    isValid,
    autopilotBranding: selectionState.autopilotBranding,
    canCustomizeAutopilotBranding: operationMode === "create",
    wingetVersions: selectionState.wingetVersions,
    canPinWinGetVersions: operationMode === "create",
    getSelectedCount,
    getTotalCount,
  };
}

function assembleTargetSelectionViewModel({
  searchQuery,
  normalizedSearch,
  setSearchQuery,
  bulkActions,
  data,
  filteredTargets,
  selection,
  selectionState,
  actions,
  canContinue,
  persistSelection,
  previousStep,
  profileSelection,
}: {
  searchQuery: string;
  normalizedSearch: string;
  setSearchQuery: (query: string) => void;
  bulkActions: BulkActions;
  data: SelectionData;
  filteredTargets: TargetSelectionViewModel["data"]["filteredTargets"];
  selection: TargetSelectionViewModel["selection"];
  selectionState: SelectionState;
  actions: TargetSelectionActionsModel;
  canContinue: boolean;
  persistSelection: () => void;
  previousStep: () => void;
  profileSelection: ReturnType<typeof useScopeProfileSelection>;
}): TargetSelectionViewModel {
  return {
    search: { query: searchQuery, normalized: normalizedSearch, setQuery: setSearchQuery },
    platformFilters: {
      selected: bulkActions.selectedPlatformFilters,
      toggle: bulkActions.togglePlatformFilter,
    },
    data: {
      filteredTargets,
      loadingCategories: data.loadingCategories,
      categoryItems: data.categoryItems,
      baselineManifest: data.baselineManifest,
      cisManifest: data.cisManifest,
      cisLoading: data.cisLoading,
    },
    selection,
    expansion: {
      expandedCategories: data.expandedCategories,
      expandedPlatforms: selectionState.expandedPlatforms,
      expandedCISCategories: selectionState.expandedCISCategories,
    },
    actions,
    navigation: {
      previousStep,
      continue: () => {
        if (canContinue) persistSelection();
      },
    },
    profiles: {
      canSave: canContinue,
      isApplying: profileSelection.isApplying,
      getCurrentSelection: profileSelection.getCurrentSelection,
      applySelection: profileSelection.applySelection,
    },
  };
}

export function useTargetSelectionController(): TargetSelectionViewModel {
  const wizard = useWizardState();
  const [searchQuery, setSearchQuery] = useState("");
  const selectionState = useTargetSelectionState(
    wizard.state.selectedTargets || [],
    wizard.state.categorySelections
  );
  const data = useTargetSelectionData();
  const sharedCatalogOptions = {
    targets: selectionState.targets,
    selectedItems: selectionState.selectedItems,
    setTargets: selectionState.setTargets,
    setExpandedCategories: data.setExpandedCategories,
    setSelectedItems: selectionState.setSelectedItems,
    setSelectedCISPolicies: selectionState.setSelectedCISPolicies,
    ensureBaselineManifest: data.ensureBaselineManifest,
    ensureCISManifest: data.ensureCISManifest,
    ensureAllCategoryItems: data.ensureAllCategoryItems,
    startSelectionUpdate: selectionState.startSelectionUpdate,
    invalidatePendingSelectionUpdates: selectionState.invalidatePendingSelectionUpdates,
  };
  const bulkActions = useTargetSelectionBulkActions({
    ...sharedCatalogOptions,
    searchQuery,
    categoryItems: data.categoryItems,
    baselineManifest: data.baselineManifest,
    cisManifest: data.cisManifest,
    cisLoading: data.cisLoading,
    ensureCategoryItems: data.ensureCategoryItems,
  });

  const normalizedSearch = searchQuery.toLowerCase().trim();
  const filteredTargets = getMatchingTargets(
    TARGETS,
    normalizedSearch,
    data.categoryItems,
    data.baselineManifest,
    data.cisManifest
  );
  const selectedTargetSet = useMemo(() => new Set(selectionState.targets), [selectionState.targets]);
  const selection = buildSelectionSummary(selectionState, data, selectedTargetSet, wizard.state.operationMode);
  const persistSelection = useTargetSelectionPersistence({
    targets: selectionState.targets,
    selectedItems: selectionState.selectedItems,
    selectedCISPolicies: selectionState.selectedCISPolicies,
    autopilotBranding: selectionState.autopilotBranding,
    wingetVersions: selectionState.wingetVersions,
    cisManifest: data.cisManifest,
    setSelectedTargets: wizard.setSelectedTargets,
    setSelectedCISCategories: wizard.setSelectedCISCategories,
    setBaselineSelection: wizard.setBaselineSelection,
    setCategorySelections: wizard.setCategorySelections,
    nextStep: wizard.nextStep,
  });
  const profileSelection = useScopeProfileSelection({
    ...sharedCatalogOptions,
    selectedCISPolicies: selectionState.selectedCISPolicies,
    autopilotBranding: selectionState.autopilotBranding,
    setAutopilotBranding: selectionState.setAutopilotBranding,
    wingetVersions: selectionState.wingetVersions,
    setWinGetVersions: selectionState.setWinGetVersions,
  });
  const actions = buildTargetSelectionActions(selectionState, data, bulkActions, normalizedSearch);
  const canContinue = selection.isValid && !profileSelection.isApplying;

  return assembleTargetSelectionViewModel({
    searchQuery,
    normalizedSearch,
    setSearchQuery,
    bulkActions,
    data,
    filteredTargets,
    selection,
    selectionState,
    actions,
    canContinue,
    persistSelection,
    previousStep: wizard.previousStep,
    profileSelection,
  });
}
