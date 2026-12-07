/**
 * Lightweight group template manifest.
 *
 * Client components use this file for counts without loading template JSON.
 * The lists are generated from public/IntuneTemplates/DynamicGroups and StaticGroups
 * (`npm run generate:templates`).
 */
import templateCatalog from "./generated/templateCatalog.json";

function countItems(files: readonly { count: number }[]): number {
  return files.reduce((total, file) => total + file.count, 0);
}

export const DYNAMIC_GROUP_TEMPLATE_PATHS: readonly string[] = templateCatalog.dynamicGroups.map(
  (file) => file.path
);
export const STATIC_GROUP_TEMPLATE_PATHS: readonly string[] = templateCatalog.staticGroups.map(
  (file) => file.path
);

export const DYNAMIC_GROUP_TEMPLATE_COUNT = countItems(templateCatalog.dynamicGroups);
export const STATIC_GROUP_TEMPLATE_COUNT = countItems(templateCatalog.staticGroups);
export const GROUP_TEMPLATE_COUNT =
  DYNAMIC_GROUP_TEMPLATE_COUNT + STATIC_GROUP_TEMPLATE_COUNT;
