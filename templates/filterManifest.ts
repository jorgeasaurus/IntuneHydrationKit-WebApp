/**
 * Lightweight device filter template manifest.
 *
 * Client components use this file for counts without loading template JSON.
 * The list is generated from public/IntuneTemplates/Filters (`npm run generate:templates`).
 */
import templateCatalog from "./generated/templateCatalog.json";

export const DEVICE_FILTER_TEMPLATE_MANIFEST: readonly { path: string; count: number }[] =
  templateCatalog.filters;

export const DEVICE_FILTER_TEMPLATE_PATHS = DEVICE_FILTER_TEMPLATE_MANIFEST.map(
  (file) => file.path
);

export const DEVICE_FILTER_TEMPLATE_COUNT = DEVICE_FILTER_TEMPLATE_MANIFEST.reduce(
  (total, file) => total + file.count,
  0
);
