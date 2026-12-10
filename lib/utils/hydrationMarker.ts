/**
 * Hydration marker utilities
 * Used to identify objects created by the Intune Hydration Kit
 */

// Default display name prefix for created objects (matches PS module $script:ImportPrefix)
export const IMPORT_PREFIX = "[IHD] ";

/** Same pattern as the PowerShell module: a bracketed tag and one trailing space. */
const IMPORT_PREFIX_PATTERN = /^\[[A-Za-z0-9][A-Za-z0-9-]{0,18}\] $/;

let runPrefix: { prefix: string; strict: boolean } = { prefix: IMPORT_PREFIX, strict: false };

/** Display name prefix of the current run. */
export function getImportPrefix(): string {
  return runPrefix.prefix;
}

/**
 * True when the run uses strict prefix matching: a tenant object can be the kit's own
 * only when its name starts with the run prefix. Bare names, [IHD] names and names that
 * differ in case are never matched.
 */
export function isStrictPrefix(): boolean {
  return runPrefix.strict;
}

/**
 * Set the prefix of the following runs. Set it before the task queue is built, because
 * template names get the prefix when they load. A prefix other than the default needs
 * strict matching. Returns a function that restores the previous configuration.
 */
export function configureImportPrefix(configuration: { prefix: string; strict: boolean }): () => void {
  const { prefix, strict } = configuration;
  if (!IMPORT_PREFIX_PATTERN.test(prefix)) {
    throw new Error(`Import prefix "${prefix}" is not valid. Use a bracketed tag and one space, for example "[smokeweb] ".`);
  }
  if (prefix !== IMPORT_PREFIX && !strict) {
    throw new Error(`Import prefix "${prefix}" needs strict matching.`);
  }
  const previous = runPrefix;
  runPrefix = { prefix, strict };
  return () => {
    runPrefix = previous;
  };
}

/**
 * The run tag as a name suffix, " - [IHD]" by default. Win32 app names end with it instead of
 * starting with the prefix, the same shape as the PowerShell module's mobile app names.
 */
export function getImportSuffix(): string {
  return ` - ${runPrefix.prefix.trimEnd()}`;
}

/**
 * True when the run can treat a tenant object with this name as its own. Every name
 * qualifies, except in strict mode, where only a name that starts with the run prefix does,
 * or for the "suffix" shape (Win32 apps), a name that ends with the run suffix.
 * Apply it to each tenant list before a name match.
 */
export function isRunVisibleName(name: string | undefined | null, shape: "prefix" | "suffix" = "prefix"): boolean {
  if (!runPrefix.strict) return true;
  if (typeof name !== "string") return false;
  return shape === "prefix" ? name.startsWith(runPrefix.prefix) : name.endsWith(getImportSuffix());
}

const caseInsensitiveEqual = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * True when a tenant object name is the same name as a name of the run. In strict mode only
 * an exact name matches, so an object whose name differs in case or punctuation is never
 * taken as the run's own. Otherwise `looseEqual` decides (case-insensitive by default).
 */
export function namesMatch(
  tenantName: string | undefined | null,
  runName: string,
  looseEqual: (a: string, b: string) => boolean = caseInsensitiveEqual
): boolean {
  if (typeof tenantName !== "string") return false;
  return runPrefix.strict ? tenantName === runName : looseEqual(tenantName, runName);
}

// Current marker (used when creating new objects)
export const HYDRATION_MARKER = "Imported by Intune Hydration Kit";

// Legacy marker (with hyphens - used in older versions)
export const HYDRATION_MARKER_LEGACY = "Imported by Intune-Hydration-Kit";

/**
 * Check if a description contains the hydration marker (current or legacy text).
 * Use this for every object type that has a description field. The [IHD] display
 * name prefix is not a marker: an administrator can give any object that name.
 * @param text The description to check
 * @returns true if the text contains either marker variant
 */
export function hasHydrationMarker(text: string | undefined | null): boolean {
  if (!text) return false;
  return text.includes(HYDRATION_MARKER) || text.includes(HYDRATION_MARKER_LEGACY);
}

const CONDITIONAL_ACCESS_MARKER_SUFFIXES = [
  " [intune hydration kit]",
  ` [${HYDRATION_MARKER.toLowerCase()}]`,
  ` [${HYDRATION_MARKER_LEGACY.toLowerCase()}]`,
];

/**
 * Check if a Conditional Access policy display name carries the hydration marker.
 * Conditional Access policies have no description field, so the kit marks them in
 * the display name: the [IHD] prefix, a marker suffix, or the marker text. In strict
 * mode the run prefix is the only marker.
 * Use this rule only for Conditional Access policies.
 */
export function hasConditionalAccessHydrationMarker(displayName: string | undefined | null): boolean {
  if (!displayName) return false;
  if (isStrictPrefix()) return displayName.startsWith(getImportPrefix());
  const normalizedDisplayName = displayName.trim().toLowerCase();
  return (
    hasHydrationMarker(displayName) ||
    displayName.startsWith(IMPORT_PREFIX) ||
    CONDITIONAL_ACCESS_MARKER_SUFFIXES.some((suffix) => normalizedDisplayName.endsWith(suffix))
  );
}

/**
 * Check if a notification message template display name carries the hydration marker.
 * Notification templates have no description field. The PowerShell module creates them
 * as "[IHD] <template name>" and deletes only names in its own template set, so the
 * marker is the [IHD] prefix together with a name from the kit's template set.
 * An unprefixed name is not accepted, because it carries no marker.
 * @param displayName The display name of the tenant object
 * @param kitTemplateNames Display names of the kit templates, with the run prefix
 */
export function hasNotificationTemplateMarker(
  displayName: string | undefined | null,
  kitTemplateNames: readonly string[]
): boolean {
  const prefix = getImportPrefix();
  if (!displayName?.startsWith(prefix)) return false;
  return kitTemplateNames.some((name) => name.startsWith(prefix) && namesMatch(displayName, name));
}

/**
 * Remove the Conditional Access marker prefix and suffix from a display name, for name matching.
 */
export function normalizeConditionalAccessPolicyName(displayName: string): string {
  let normalized = displayName.trim().toLowerCase();
  const importPrefix = getImportPrefix().toLowerCase();

  if (normalized.startsWith(importPrefix)) {
    normalized = normalized.slice(importPrefix.length);
  }

  const markerSuffix = CONDITIONAL_ACCESS_MARKER_SUFFIXES.find((suffix) => normalized.endsWith(suffix));
  if (markerSuffix) {
    normalized = normalized.slice(0, -markerSuffix.length);
  }

  return normalized.trim();
}

/**
 * Add the hydration marker to a description if not already present
 * @param description The existing description
 * @returns The description with the marker added (or unchanged if already present)
 */
export function addHydrationMarker(description: string | undefined | null): string {
  const desc = String(description || "");
  if (desc.includes(HYDRATION_MARKER) || desc.includes(HYDRATION_MARKER_LEGACY)) {
    return desc;
  }
  return desc ? `${desc} - ${HYDRATION_MARKER}` : HYDRATION_MARKER;
}

const CURRENT_MARKER_SPACE_SUFFIX = " " + HYDRATION_MARKER;
const CURRENT_MARKER_HYPHEN_SUFFIX = " - " + HYDRATION_MARKER;

/**
 * Add the hydration marker with the shared " - " separator, or replace a trailing plain space
 * before the current marker with " - ". All other description text and the legacy marker
 * ("Imported by Intune-Hydration-Kit") stay unchanged.
 */
export function normalizeHydrationMarkerSeparator(description: string | undefined | null): string {
  const marked = addHydrationMarker(description);
  if (
    marked.endsWith(CURRENT_MARKER_SPACE_SUFFIX) &&
    !marked.endsWith(CURRENT_MARKER_HYPHEN_SUFFIX)
  ) {
    const prefix = marked.slice(0, -CURRENT_MARKER_SPACE_SUFFIX.length);
    if (prefix.trim().length > 0) {
      return `${prefix}${CURRENT_MARKER_HYPHEN_SUFFIX}`;
    }
  }
  return marked;
}

/**
 * Add the run prefix to a display name if not already present
 * @param displayName The display name to prefix
 * @returns The display name with the run prefix
 */
export function addImportPrefix(displayName: string): string {
  const prefix = getImportPrefix();
  if (displayName.startsWith(prefix)) {
    return displayName;
  }
  return `${prefix}${displayName}`;
}
