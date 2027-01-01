import { useEffect, useRef, useState } from "react";
import type { TaskCategory, OIBPlatformId, CategorySelections } from "@/types/hydration";
import type { AutopilotBrandingCustomization } from "@/lib/win32/autopilotBrandingConfig";
import { toggleSetValue } from "@/components/wizard/targetSelectionHelpers";

function getInitialSelectedItems(
  categorySelections?: CategorySelections
): Record<string, Set<string>> {
  const initial: Record<string, Set<string>> = {};

  if (!categorySelections) {
    return initial;
  }

  for (const [key, selection] of Object.entries(categorySelections)) {
    if (selection && "selectedItems" in selection) {
      initial[key] = new Set(selection.selectedItems);
    } else if (key === "baseline" && selection && "selectedPolicies" in selection) {
      initial[key] = new Set(selection.selectedPolicies);
    }
  }

  return initial;
}

/**
 * Tracks a monotonic generation counter for async selection writers (category defaults,
 * platform filters, Select All). A profile apply, Deselect All, or unmount increments it,
 * so a load that finishes late cannot overwrite a newer selection.
 */
function useSelectionGeneration() {
  const selectionGeneration = useRef(0);
  const startSelectionUpdate = () => {
    const generation = selectionGeneration.current;
    return () => selectionGeneration.current === generation;
  };
  const invalidatePendingSelectionUpdates = () => {
    selectionGeneration.current += 1;
  };

  useEffect(() => () => {
    selectionGeneration.current += 1;
  }, []);

  return { startSelectionUpdate, invalidatePendingSelectionUpdates };
}

export function useTargetSelectionState(
  initialTargets: TaskCategory[],
  categorySelections?: CategorySelections
) {
  const [targets, setTargets] = useState<TaskCategory[]>(initialTargets);
  const [selectedItems, setSelectedItems] = useState<Record<string, Set<string>>>(
    () => getInitialSelectedItems(categorySelections)
  );
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<OIBPlatformId>>(() => new Set());
  const [expandedCISCategories, setExpandedCISCategories] = useState<Set<string>>(() => new Set());
  const [selectedCISPolicies, setSelectedCISPolicies] = useState<Set<string>>(
    () => new Set(categorySelections?.cisBaseline?.selectedItems || [])
  );
  // Undefined: the Autopilot Branding app uses the kit configuration without change.
  const [autopilotBranding, setAutopilotBranding] = useState<AutopilotBrandingCustomization | undefined>(
    categorySelections?.win32Apps?.autopilotBranding
  );
  // Pinned WinGet versions by Win32 app template ID. An app that is not a key uses the latest version.
  const [wingetVersions, setWinGetVersions] = useState<Record<string, string>>(
    () => ({ ...categorySelections?.win32Apps?.wingetVersions })
  );
  const { startSelectionUpdate, invalidatePendingSelectionUpdates } = useSelectionGeneration();

  const setWinGetVersion = (templateId: string, version: string | undefined) => {
    setWinGetVersions((prev) => {
      const next = { ...prev };
      if (version === undefined) delete next[templateId];
      else next[templateId] = version;
      return next;
    });
  };

  const toggleItem = (category: TaskCategory, itemName: string) => {
    setSelectedItems((prev) => ({
      ...prev,
      [category]: toggleSetValue(prev[category] ?? new Set<string>(), itemName),
    }));
  };

  const toggleCISPolicy = (policyPath: string) => {
    setSelectedCISPolicies((prev) => toggleSetValue(prev, policyPath));
  };

  const toggleCISCategoryExpanded = (categoryFolder: string) => {
    setExpandedCISCategories((prev) => toggleSetValue(prev, categoryFolder));
  };

  const togglePlatformExpanded = (platform: OIBPlatformId) => {
    setExpandedPlatforms((prev) => toggleSetValue(prev, platform));
  };

  const removeTarget = (targetId: TaskCategory) => {
    setTargets((prev) => prev.filter((id) => id !== targetId));
    setSelectedItems((items) => {
      const next = { ...items };
      delete next[targetId];
      return next;
    });
    if (targetId === "cisBaseline") {
      setSelectedCISPolicies(new Set());
      setExpandedCISCategories(new Set());
    }
  };

  return {
    targets,
    setTargets,
    selectedItems,
    setSelectedItems,
    expandedPlatforms,
    expandedCISCategories,
    selectedCISPolicies,
    setSelectedCISPolicies,
    autopilotBranding,
    setAutopilotBranding,
    wingetVersions,
    setWinGetVersions,
    setWinGetVersion,
    toggleItem,
    toggleCISPolicy,
    toggleCISCategoryExpanded,
    togglePlatformExpanded,
    removeTarget,
    startSelectionUpdate,
    invalidatePendingSelectionUpdates,
  };
}
