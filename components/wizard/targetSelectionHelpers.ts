import type { TaskCategory } from "@/types/hydration";
import {
  getDefaultSelectableItems,
  getMatchingItemNames,
  platformMatchesItem,
  type CategoryItem,
  type OSPlatformFilterId,
} from "@/components/wizard/targetSelectionModel";

/** Toggle a single value inside a Set, returning a new Set instance. */
export function toggleSetValue<T>(current: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(current);
  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }
  return next;
}

/** Return a new Set with all values in `toRemove` omitted. */
export function subtractSet(
  current: ReadonlySet<string> | undefined,
  toRemove: ReadonlySet<string>
): Set<string> {
  return new Set([...(current ?? [])].filter((item) => !toRemove.has(item)));
}

/** Merge per-category item additions into an existing selection record. */
export function mergeSelectionAdditions(
  prev: Record<string, Set<string>>,
  additions: Record<string, readonly string[]>
): Record<string, Set<string>> {
  const next = { ...prev };
  for (const [category, names] of Object.entries(additions)) {
    next[category] = new Set([...(prev[category] ?? []), ...names]);
  }
  return next;
}

/** Toggle an entire group of policy paths (select all if any missing, otherwise deselect all). */
export function togglePolicyPathsInSet(
  current: ReadonlySet<string>,
  paths: readonly string[]
): Set<string> {
  const allSelected = paths.every((path) => current.has(path));
  const next = new Set(current);
  for (const path of paths) {
    if (allSelected) {
      next.delete(path);
    } else {
      next.add(path);
    }
  }
  return next;
}

export function areAllPathsSelected(
  selected: ReadonlySet<string>,
  paths: readonly string[]
): boolean {
  return paths.every((path) => selected.has(path));
}

export function areSomePathsSelected(
  selected: ReadonlySet<string>,
  paths: readonly string[]
): boolean {
  let count = 0;
  for (const path of paths) {
    if (selected.has(path)) count += 1;
  }
  return count > 0 && count < paths.length;
}

/** Collect matching item names across all loaded non-manifest categories for a search query. */
export function collectSearchAdditions(
  categoryItems: Record<string, CategoryItem[]>,
  search: string
): Record<string, string[]> {
  const additions: Record<string, string[]> = {};
  for (const [category, items] of Object.entries(categoryItems)) {
    const matchingNames = getMatchingItemNames(items, search);
    if (matchingNames.length > 0) {
      additions[category] = matchingNames;
    }
  }
  return additions;
}

/** Remove search-matching item names across all loaded non-manifest categories. */
export function removeSearchMatchesFromCategories(
  categoryItems: Record<string, CategoryItem[]>,
  selectedItems: Record<string, Set<string>>,
  search: string
): Record<string, Set<string>> {
  const next: Record<string, Set<string>> = {};
  for (const [category, items] of Object.entries(categoryItems)) {
    const matchingNameSet = new Set(getMatchingItemNames(items, search));
    next[category] = subtractSet(selectedItems[category], matchingNameSet);
  }
  return next;
}

/** Return default-selectable item names for a category, optionally filtered by active platforms. */
export function getSelectableNamesForPlatforms(
  items: CategoryItem[],
  category: TaskCategory,
  platforms: readonly OSPlatformFilterId[]
): string[] {
  const selectable = getDefaultSelectableItems(items);
  const matching =
    platforms.length > 0
      ? selectable.filter((item) =>
          platforms.some((platform) => platformMatchesItem(platform, item, category))
        )
      : selectable;
  return matching.map((item) => item.displayName);
}

/**
 * Filter a selected set when a platform filter is removed.
 * Items that do not belong to `removedPlatform`, or still match any of `remainingPlatforms`, stay selected.
 */
export function filterSelectionAfterPlatformRemoval<TItem>(
  current: ReadonlySet<string>,
  itemsByKey: ReadonlyMap<string, TItem>,
  matchesPlatform: (item: TItem, platform: OSPlatformFilterId) => boolean,
  removedPlatform: OSPlatformFilterId,
  remainingPlatforms: readonly OSPlatformFilterId[]
): Set<string> {
  return new Set(
    [...current].filter((key) => {
      const item = itemsByKey.get(key);
      if (!item) return true;
      if (!matchesPlatform(item, removedPlatform)) return true;
      return remainingPlatforms.some((platform) => matchesPlatform(item, platform));
    })
  );
}
