/* oxlint-disable react-doctor/async-await-in-loop -- template loading preserves manifest order and per-file fallback behavior. */
/**
 * Template loader for Intune Hydration Kit
 * Loads templates from local IntuneTemplates directory
 */

import { HYDRATION_MARKER, addHydrationMarker, addImportPrefix, getImportPrefix, isStrictPrefix } from "@/lib/utils/hydrationMarker";
import { DEVICE_FILTER_TEMPLATE_PATHS } from "@/templates/filterManifest";
import templateCatalog from "@/templates/generated/templateCatalog.json";
import { DYNAMIC_GROUP_TEMPLATE_PATHS, STATIC_GROUP_TEMPLATE_PATHS } from "@/templates/groupManifest";
import type { DeviceFilter } from "@/types/graph";
import type { NotificationTemplate } from "@/lib/graph/notifications";
import {
  CLOUD_PKI_CA_FOLDER,
  classifyCloudPkiTemplate,
  getCloudPkiFolder,
  getFileBaseName,
  isCloudPkiCaKind,
  sortCloudPkiTemplates,
  type CloudPkiCertSource,
  type CloudPkiTemplate,
} from "@/lib/templates/cloudPkiTypes";

export type { CloudPkiTemplate };

const TEMPLATES_BASE_PATH = "/IntuneTemplates";

export interface GroupTemplate {
  displayName: string;
  description: string;
  membershipRule?: string; // Optional for static/assigned groups
  isStaticGroup?: boolean; // Flag to indicate this is a static group
  /** The group needs the Intune Provisioning Client service principal as an owner (Autopilot device preparation). */
  requiresServicePrincipalOwner?: boolean;
}

export interface FilterTemplate {
  displayName: string;
  description: string;
  platform: DeviceFilter["platform"];
  rule: string;
}

type RawFilterTemplate = Omit<FilterTemplate, "platform"> & { platform: string };

interface RawJsonTemplate extends Record<string, unknown> {
  "@odata.type"?: string;
  description?: string;
  displayName?: string;
  filters?: RawFilterTemplate[];
  groups?: GroupTemplate[];
  name?: string;
  platforms?: string;
}

/**
 * Records the template files that could not be read during one load.
 * Loaders still return what they could read; a non-empty `failedFiles` means that result is incomplete.
 */
export interface TemplateLoadReport {
  failedFiles: string[];
}

function reportFailedFile(report: TemplateLoadReport | undefined, file: string): void {
  report?.failedFiles.push(file);
}

interface JsonFileLoaderOptions {
  basePath?: string;
  fileLabel?: string;
  warn?: boolean;
  report?: TemplateLoadReport;
}

async function loadJsonTemplateFiles<T>(
  files: readonly string[],
  normalize: (template: RawJsonTemplate, file: string) => T[],
  options: JsonFileLoaderOptions = {}
): Promise<T[]> {
  const templates: T[] = [];
  const basePath = options.basePath ?? TEMPLATES_BASE_PATH;

  for (const file of files) {
    const fileLabel = options.fileLabel ? `${options.fileLabel} ${file}` : file;

    try {
      const response = await fetch(`${basePath}/${file}`);
      if (!response.ok) {
        const message = `Failed to fetch ${fileLabel}: HTTP ${response.status} ${response.statusText}`;
        if (options.warn) console.warn(message);
        else console.error(message);
        reportFailedFile(options.report, file);
        continue;
      }

      templates.push(...normalize(await response.json(), file));
    } catch (error) {
      const message = `Error loading ${fileLabel}:`;
      if (options.warn) console.warn(message, error);
      else console.error(message, error);
      reportFailedFile(options.report, file);
    }
  }

  return templates;
}

/**
 * Check the platform of a filter template. The value is sent to Graph as the template
 * gives it: "androidForWork" (Android Enterprise) and "android" (device administrator)
 * are different platforms, and a filter's platform cannot change after it is created.
 */
function normalizeFilterPlatform(platform: string): FilterTemplate["platform"] {
  switch (platform) {
    case "android":
    case "androidForWork":
    case "iOS":
    case "macOS":
    case "windows10AndLater":
      return platform;
    default:
      throw new Error(`Unsupported device filter platform: ${platform}`);
  }
}

export interface ComplianceTemplate {
  "@odata.type"?: string;
  displayName: string;
  description: string;
  [key: string]: unknown;
}

export interface ConditionalAccessTemplate {
  displayName: string;
  state: string;
  conditions: unknown;
  grantControls: unknown;
  sessionControls: unknown;
}

export interface AppProtectionTemplate {
  "@odata.type": string;
  displayName: string;
  description: string;
  [key: string]: unknown;
}

function getTemplateFileName(filePath: string): string {
  return filePath.split("/").pop()?.replace(/\.json$/i, "") ?? filePath;
}

/**
 * Fetch dynamic groups from local templates
 */
export async function fetchDynamicGroups(report?: TemplateLoadReport): Promise<GroupTemplate[]> {
  return loadJsonTemplateFiles(DYNAMIC_GROUP_TEMPLATE_PATHS, (data) =>
    Array.isArray(data.groups)
      ? data.groups.map((group) => ({
          ...group,
          displayName: addImportPrefix(group.displayName),
          description: addHydrationMarker(group.description),
        }))
      : [],
    { report }
  );
}

/**
 * Fetch static groups from local templates
 */
export async function fetchStaticGroups(report?: TemplateLoadReport): Promise<GroupTemplate[]> {
  return loadJsonTemplateFiles(STATIC_GROUP_TEMPLATE_PATHS, (data) =>
    Array.isArray(data.groups)
      ? data.groups.map((group) => ({
          ...group,
          displayName: addImportPrefix(group.displayName),
          description: addHydrationMarker(group.description),
          isStaticGroup: true, // Mark as static group (assigned membership, not dynamic)
        }))
      : [],
    { report }
  );
}

/**
 * Fetch device filters from local templates
 */
export async function fetchFilters(report?: TemplateLoadReport): Promise<FilterTemplate[]> {
  return loadJsonTemplateFiles(DEVICE_FILTER_TEMPLATE_PATHS, (data) =>
    Array.isArray(data.filters)
      ? data.filters.map((filter) => ({
          ...filter,
          displayName: addImportPrefix(filter.displayName),
          description: addHydrationMarker(filter.description),
          platform: normalizeFilterPlatform(filter.platform),
        }))
      : [],
    { report }
  );
}

/**
 * Fetch compliance policies from local templates
 */
export async function fetchCompliancePolicies(report?: TemplateLoadReport): Promise<ComplianceTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.compliance, (data) => {
    // Compliance files contain single policy objects
    // Some use @odata.type (Windows, iOS, macOS, Android), others use platforms/technologies (Linux)
    if (data["@odata.type"] || data.platforms) {
      const policy: ComplianceTemplate = {
        ...data,
        // A V2 (Settings Catalog) policy is created with `name`. Only strict prefix mode adds the prefix to it.
        ...(isStrictPrefix() && typeof data.name === "string" ? { name: `${getImportPrefix()}${data.name}` } : {}),
        displayName: `${getImportPrefix()}${data.displayName ?? ""}`,
        description: addHydrationMarker(data.description),
      };
      return [policy];
    }

    return [];
  }, { report });
}

/**
 * Fetch conditional access policies from local templates
 */
export async function fetchConditionalAccessPolicies(report?: TemplateLoadReport): Promise<ConditionalAccessTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.conditionalAccess, (data, file) => {
    const displayName = data.displayName ?? getTemplateFileName(file);

    // CA policy files contain single policy objects
    if (displayName) {
      const policy: ConditionalAccessTemplate = {
        ...data,
        displayName: `${getImportPrefix()}${displayName}`,
        state: "disabled", // CA policies are always created in disabled state
        conditions: data.conditions,
        grantControls: data.grantControls,
        sessionControls: data.sessionControls,
      };
      return [policy];
    }

    return [];
  }, { report });
}

/**
 * Fetch app protection policies from local templates
 */
export async function fetchAppProtectionPolicies(report?: TemplateLoadReport): Promise<AppProtectionTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.appProtection, (data) => {
    // App Protection files contain single policy objects, not arrays
    if (data["@odata.type"]) {
      const policy: AppProtectionTemplate = {
        ...data,
        "@odata.type": data["@odata.type"],
        displayName: `${getImportPrefix()}${data.displayName ?? ""}`,
        description: addHydrationMarker(data.description),
      };
      return [policy];
    }

    return [];
  }, { report });
}

/**
 * Fetch enrollment profiles from local templates
 */
export async function fetchEnrollmentProfiles(report?: TemplateLoadReport): Promise<unknown[]> {
  return loadJsonTemplateFiles(
    templateCatalog.enrollment,
    (profile) => {
      // Device Preparation uses "name" instead of "displayName"
      const nameField = profile.displayName ? "displayName" : "name";
      return [{
        ...profile,
        [nameField]: `${getImportPrefix()}${profile[nameField] ?? ""}`,
        description: profile.description
          ? `${profile.description} ${HYDRATION_MARKER}`
          : HYDRATION_MARKER,
      }];
    },
    {
      fileLabel: "enrollment profile",
      warn: true,
      report,
    }
  );
}

/**
 * Fetch notification templates from local templates
 */
export async function fetchNotificationTemplates(report?: TemplateLoadReport): Promise<NotificationTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.notification, (data) => {
    if (data.displayName) {
      return [
        {
          ...data,
          displayName: addImportPrefix(data.displayName),
        },
      ];
    }

    return [];
  }, { report });
}

/**
 * OpenIntuneBaseline manifest types
 */
export interface OIBManifest {
  totalFiles: number;
  platforms: Array<{
    id: string;
    name: string;
    count: number;
  }>;
  files: OIBManifestFile[];
}

export interface OIBManifestFile {
  path: string;
  platform: string;
  policyType: string;
  displayName: string;
}

export interface BaselinePolicy {
  "@odata.type"?: string;
  name?: string;
  displayName?: string;
  description?: string;
  platforms?: string;
  technologies?: string;
  settings?: unknown[];
  _oibPlatform: string;
  _oibPolicyType: string;
  _oibFilePath: string;
  [key: string]: unknown;
}

const OIB_PATH = "/IntuneTemplates/OpenIntuneBaseline";
const OIB_POLICY_TYPE_FOLDERS = new Set([
  "SettingsCatalog",
  "CompliancePolicies",
  "AppProtection",
  "DeviceConfiguration",
  "UpdatePolicies",
  "DriverUpdateProfiles",
]);

interface StoredManifestFile {
  path: string;
  displayName: string;
}

interface StoredOIBManifest extends Omit<OIBManifest, "files"> {
  files: StoredManifestFile[];
}

function getManifestPathParts(filePath: string): string[] {
  return filePath.replace(/\\/g, "/").split("/");
}

function enrichOIBManifestFile(file: StoredManifestFile): OIBManifestFile {
  const pathParts = getManifestPathParts(file.path);

  return {
    ...file,
    platform: pathParts[0] ?? "",
    policyType:
      pathParts.slice(1, -1).find((part) => OIB_POLICY_TYPE_FOLDERS.has(part)) ?? "",
  };
}

/**
 * Parse JSON that may be UTF-16 LE or UTF-8 encoded
 * Handles BOM markers and tries multiple encodings
 */
function parseJsonWithEncoding(buffer: ArrayBuffer): unknown {
  const bytes = new Uint8Array(buffer);

  // Check for UTF-16 LE BOM (0xFF 0xFE)
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
    const decoder = new TextDecoder("utf-16le");
    const text = decoder.decode(buffer.slice(2));
    return JSON.parse(text.replace(/\0/g, ""));
  }

  // Check for UTF-8 BOM (0xEF 0xBB 0xBF)
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    const decoder = new TextDecoder("utf-8");
    return JSON.parse(decoder.decode(buffer.slice(3)));
  }

  // Try UTF-8 first (most common)
  try {
    const decoder = new TextDecoder("utf-8");
    return JSON.parse(decoder.decode(buffer));
  } catch {
    // Fallback to UTF-16 LE without BOM
    const decoder = new TextDecoder("utf-16le");
    const text = decoder.decode(buffer);
    return JSON.parse(text.replace(/\0/g, ""));
  }
}

async function fetchEncodedJsonTemplateFile(
  basePath: string,
  filePath: string,
  label: string
): Promise<unknown | null> {
  try {
    const encodedPath = filePath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
    const response = await fetch(`${basePath}/${encodedPath}`);
    if (!response.ok) {
      console.error(`Failed to fetch ${filePath}: ${response.statusText}`);
      return null;
    }

    const buffer = await response.arrayBuffer();
    return parseJsonWithEncoding(buffer);
  } catch (error) {
    console.error(`Error fetching ${label} ${filePath}:`, error);
    return null;
  }
}

async function fetchTemplateManifest<
  TStored extends { files: StoredManifestFile[] },
  TEnrichedFile,
>(
  basePath: string,
  label: string,
  enrichFile: (file: StoredManifestFile) => TEnrichedFile
): Promise<(Omit<TStored, "files"> & { files: TEnrichedFile[] }) | null> {
  try {
    const response = await fetch(`${basePath}/manifest.json`);
    if (!response.ok) {
      console.warn(`${label} manifest not found. Run: npm run generate:templates`);
      return null;
    }
    const manifest = (await response.json()) as TStored;
    return {
      ...manifest,
      files: manifest.files.map(enrichFile),
    };
  } catch (error) {
    console.error(`Error fetching ${label} manifest:`, error);
    return null;
  }
}

/**
 * Fetch a single OpenIntuneBaseline policy from local templates
 */
async function fetchOIBFile(filePath: string): Promise<unknown | null> {
  return fetchEncodedJsonTemplateFile(OIB_PATH, filePath, "OIB policy");
}

function transformOIBPolicy(
  policyObj: Record<string, unknown>,
  file: OIBManifestFile
): BaselinePolicy {
  const displayName =
    (policyObj.name as string) ||
    (policyObj.displayName as string) ||
    file.displayName;

  const prefixedName = addImportPrefix(displayName);

  return {
    ...policyObj,
    ...(policyObj.name ? { name: addImportPrefix(policyObj.name as string) } : {}),
    displayName: prefixedName,
    _oibPlatform: file.platform,
    _oibPolicyType: file.policyType,
    _oibFilePath: file.path,
    description: addHydrationMarker(policyObj.description as string | undefined),
  };
}

export interface AppleUpdateTemplate {
  "@odata.type"?: string;
  name: string;
  displayName: string;
  description: string;
  platforms: string;
  settings: unknown[];
  _appleUpdateFilePath: string;
  [key: string]: unknown;
}

/**
 * Fetch the Apple declarative device management (DDM) software update policies from local
 * templates. They are Settings Catalog policies, so `name` is the name that Graph stores.
 */
export async function fetchAppleUpdatePolicies(report?: TemplateLoadReport): Promise<AppleUpdateTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.appleUpdates, (data, file) => {
    if (typeof data.name !== "string" || !Array.isArray(data.settings)) return [];
    const name = addImportPrefix(data.name);
    return [
      {
        ...data,
        name,
        displayName: name,
        description: addHydrationMarker(data.description as string | undefined),
        platforms: String(data.platforms ?? ""),
        settings: data.settings,
        _appleUpdateFilePath: file,
      },
    ];
  }, { report });
}

export interface SecurityBaselineTemplate {
  "@odata.type"?: string;
  name: string;
  displayName: string;
  description: string;
  platforms: string;
  settings: unknown[];
  templateReference?: Record<string, unknown>;
  _securityBaselineFilePath: string;
  [key: string]: unknown;
}

/**
 * Fetch the Microsoft security baselines (Microsoft 365 Apps for Enterprise and Microsoft Defender
 * for Endpoint) from local templates. They are Settings Catalog policies that keep their baseline
 * templateReference, so `name` is the name that Graph stores.
 */
export async function fetchSecurityBaselinePolicies(report?: TemplateLoadReport): Promise<SecurityBaselineTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.securityBaselines, (data, file) => {
    if (typeof data.name !== "string" || !Array.isArray(data.settings)) return [];
    const name = addImportPrefix(data.name);
    return [
      {
        ...data,
        name,
        displayName: name,
        description: addHydrationMarker(data.description as string | undefined),
        platforms: String(data.platforms ?? ""),
        settings: data.settings,
        _securityBaselineFilePath: file,
      },
    ];
  }, { report });
}

export interface EndpointPrivilegeManagementTemplate {
  "@odata.type"?: string;
  name: string;
  displayName: string;
  description: string;
  platforms: string;
  settings: unknown[];
  _endpointPrivilegeManagementFilePath: string;
  [key: string]: unknown;
}

/**
 * Fetch the Windows Endpoint Privilege Management (EPM) policies from local templates.
 * They are Settings Catalog policies, so `name` is the name that Graph stores.
 */
export async function fetchEndpointPrivilegeManagementPolicies(
  report?: TemplateLoadReport
): Promise<EndpointPrivilegeManagementTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.endpointPrivilegeManagement, (data, file) => {
    if (typeof data.name !== "string" || !Array.isArray(data.settings)) return [];
    const name = addImportPrefix(data.name);
    return [
      {
        ...data,
        name,
        displayName: name,
        description: addHydrationMarker(data.description as string | undefined),
        platforms: String(data.platforms ?? ""),
        settings: data.settings,
        _endpointPrivilegeManagementFilePath: file,
      },
    ];
  }, { report });
}

export interface MaintenanceWindowTemplate {
  "@odata.type"?: string;
  name: string;
  displayName: string;
  description: string;
  platforms: string;
  settings: unknown[];
  _maintenanceWindowFilePath: string;
  [key: string]: unknown;
}

/**
 * Fetch the Windows update maintenance window policies from local templates.
 * They are Settings Catalog policies, so `name` is the name that Graph stores.
 */
export async function fetchMaintenanceWindowPolicies(
  report?: TemplateLoadReport
): Promise<MaintenanceWindowTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.maintenanceWindows, (data, file) => {
    if (typeof data.name !== "string" || !Array.isArray(data.settings)) return [];
    const name = addImportPrefix(data.name);
    return [
      {
        ...data,
        name,
        displayName: name,
        description: addHydrationMarker(data.description as string | undefined),
        platforms: String(data.platforms ?? ""),
        settings: data.settings,
        _maintenanceWindowFilePath: file,
      },
    ];
  }, { report });
}

/**
 * A Windows remediation (device health script) template. The detection and remediation
 * scripts that the template folder bundles are loaded and held as base64 of their UTF-8 text,
 * the form that /deviceManagement/deviceHealthScripts expects.
 */
export interface RemediationTemplate {
  "@odata.type"?: string;
  displayName: string;
  description: string;
  detectionScriptContent: string;
  remediationScriptContent?: string;
  _remediationFilePath: string;
  [key: string]: unknown;
}

/** Base64 of the UTF-8 bytes of a text. `btoa` alone accepts only Latin-1 characters. */
function encodeUtf8Base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The path of a script file next to its remediation template. Like
 * Resolve-HydrationTemplateChildPath in the module, a path that leaves the template folder
 * is refused.
 */
function resolveRemediationScriptPath(templateFile: string, scriptFile: string, label: string): string {
  const unsafe =
    scriptFile.includes("\\") ||
    scriptFile.startsWith("/") ||
    /^[a-zA-Z]:/.test(scriptFile) ||
    scriptFile.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
  if (unsafe) throw new Error(`${label} '${scriptFile}' is not a path inside the template folder.`);
  const folder = templateFile.includes("/") ? templateFile.slice(0, templateFile.lastIndexOf("/")) : "";
  return folder ? `${folder}/${scriptFile}` : scriptFile;
}

/**
 * The base64 content of a remediation script: from the bundled file when the template names
 * one, otherwise from inline base64 content. Mirrors Resolve-RemediationScriptBase64 in
 * Import-IntuneRemediation.
 */
async function resolveRemediationScriptBase64(
  templateFile: string,
  scriptFile: unknown,
  inlineBase64: unknown,
  label: string,
  required: boolean
): Promise<string | undefined> {
  if (typeof scriptFile === "string" && scriptFile.trim()) {
    const scriptPath = resolveRemediationScriptPath(templateFile, scriptFile, label);
    const encodedPath = scriptPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
    const response = await fetch(`${TEMPLATES_BASE_PATH}/${encodedPath}`);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${label} '${scriptFile}': HTTP ${response.status} ${response.statusText}`);
    }
    // text() decodes UTF-8 and drops a byte order mark, as File.ReadAllText does in the module.
    const content = await response.text();
    if (!content.trim()) throw new Error(`${label} '${scriptFile}' is empty.`);
    return encodeUtf8Base64(content);
  }

  if (typeof inlineBase64 === "string" && inlineBase64.trim()) {
    if (atob(inlineBase64).length === 0) throw new Error(`${label} inline content is empty.`);
    return inlineBase64;
  }

  if (required) {
    throw new Error(`Missing ${label} (provide detectionScriptFile or detectionScriptContent).`);
  }
  return undefined;
}

/**
 * Fetch the Windows remediation templates from local templates, with their bundled
 * detection and remediation scripts. A template whose scripts cannot be read is left out
 * and reported as a failed file.
 */
export async function fetchRemediationTemplates(report?: TemplateLoadReport): Promise<RemediationTemplate[]> {
  const rawTemplates = await loadJsonTemplateFiles(
    templateCatalog.remediations,
    (data, file) => (typeof data.displayName === "string" && data.displayName.trim() ? [{ data, file }] : []),
    { report }
  );

  const templates: RemediationTemplate[] = [];
  for (const { data, file } of rawTemplates) {
    try {
      const detectionScriptContent = await resolveRemediationScriptBase64(
        file,
        data.detectionScriptFile,
        data.detectionScriptContent,
        "Detection script file",
        true
      );
      const remediationScriptContent = await resolveRemediationScriptBase64(
        file,
        data.remediationScriptFile,
        data.remediationScriptContent,
        "Remediation script file",
        false
      );
      const template: RemediationTemplate = {
        ...data,
        displayName: addImportPrefix(data.displayName as string),
        description: addHydrationMarker(data.description as string | undefined),
        detectionScriptContent: detectionScriptContent as string,
        _remediationFilePath: file,
      };
      // The scripts are now inline content; the file names are not Graph properties.
      delete template.detectionScriptFile;
      delete template.remediationScriptFile;
      if (remediationScriptContent) template.remediationScriptContent = remediationScriptContent;
      else delete template.remediationScriptContent;
      templates.push(template);
    } catch (error) {
      console.error(`Error loading remediation template ${file}:`, error);
      reportFailedFile(report, file);
    }
  }
  return templates;
}

/**
 * A Windows update policy template: a Windows feature update profile
 * (/deviceManagement/windowsFeatureUpdateProfiles) or a Windows quality update policy
 * (/deviceManagement/windowsQualityUpdatePolicies).
 */
export interface WindowsUpdateTemplate {
  "@odata.type": string;
  displayName: string;
  description: string;
  _windowsUpdateFilePath: string;
  [key: string]: unknown;
}

/**
 * Fetch the Windows update policy templates from local templates. As in
 * Import-IntuneWindowsUpdatePolicy, a template needs a displayName and an @odata.type.
 */
export async function fetchWindowsUpdatePolicies(report?: TemplateLoadReport): Promise<WindowsUpdateTemplate[]> {
  return loadJsonTemplateFiles(templateCatalog.windowsUpdates, (data, file) => {
    const odataType = data["@odata.type"];
    if (typeof data.displayName !== "string" || !data.displayName.trim() || typeof odataType !== "string" || !odataType) {
      return [];
    }
    return [
      {
        ...data,
        "@odata.type": odataType,
        displayName: addImportPrefix(data.displayName),
        description: addHydrationMarker(data.description as string | undefined),
        _windowsUpdateFilePath: file,
      },
    ];
  }, { report });
}

/**
 * Fetch the Cloud PKI CA, trusted certificate, and SCEP certificate templates from local templates.
 * Classifies each template by folder and @odata.type, maps each trusted certificate template's
 * certFileName to its CA template (RootCA or IssuingCA), and returns templates in create dependency order.
 */
export async function fetchCloudPkiTemplates(report?: TemplateLoadReport): Promise<CloudPkiTemplate[]> {
  const loaded = await loadJsonTemplateFiles<CloudPkiTemplate>(templateCatalog.cloudPki, (data, file) => {
    const odataType = data["@odata.type"];
    const displayName = data.displayName;
    const caType = typeof data.cloudCertificationAuthorityType === "string"
      ? data.cloudCertificationAuthorityType
      : undefined;
    const kind = typeof odataType === "string" ? classifyCloudPkiTemplate(odataType, caType) : undefined;
    const folder = getCloudPkiFolder(file);
    if (!kind || typeof displayName !== "string" || !displayName.trim()) {
      reportFailedFile(report, file);
      return [];
    }
    if (isCloudPkiCaKind(kind) !== (folder === CLOUD_PKI_CA_FOLDER)) {
      reportFailedFile(report, file);
      return [];
    }
    return [
      {
        ...data,
        "@odata.type": odataType as string,
        displayName: addImportPrefix(displayName),
        description: addHydrationMarker(data.description as string | undefined),
        _cloudPkiFilePath: file,
        _cloudPkiFolder: folder,
        _cloudPkiKind: kind,
      } satisfies CloudPkiTemplate,
    ];
  }, { report });

  // A trusted certificate template names its CA through certFileName (for example Cloud-PKI-Root-CA.cer
  // for CloudPKI/Cloud-PKI-Root-CA.json), matching Import-IntuneCloudPki in the module.
  const caKindByBaseName = new Map<string, CloudPkiCertSource>();
  for (const template of loaded) {
    if (template._cloudPkiKind === "RootCA" || template._cloudPkiKind === "IssuingCA") {
      caKindByBaseName.set(getFileBaseName(template._cloudPkiFilePath).toLowerCase(), template._cloudPkiKind);
    }
  }

  const resolved: CloudPkiTemplate[] = [];
  for (const template of loaded) {
    if (template._cloudPkiKind === "TrustedRoot") {
      const certFileName = typeof template.certFileName === "string" ? template.certFileName : "";
      const certSource = certFileName ? caKindByBaseName.get(getFileBaseName(certFileName).toLowerCase()) : undefined;
      if (!certSource) {
        reportFailedFile(report, template._cloudPkiFilePath);
        continue;
      }
      resolved.push({ ...template, _cloudPkiCertSource: certSource });
    } else {
      resolved.push(template);
    }
  }

  return sortCloudPkiTemplates(resolved, "create");
}

/**
 * Fetch the OpenIntuneBaseline manifest
 */
export async function fetchOIBManifest(): Promise<OIBManifest | null> {
  return fetchTemplateManifest<StoredOIBManifest, OIBManifestFile>(
    OIB_PATH,
    "OpenIntuneBaseline",
    enrichOIBManifestFile
  );
}

/**
 * Fetch OpenIntuneBaseline policies from local templates
 */
export async function fetchBaselinePolicies(report?: TemplateLoadReport): Promise<BaselinePolicy[]> {
  const allPolicies: BaselinePolicy[] = [];

  try {
    const manifest = await fetchOIBManifest();
    if (!manifest) {
      console.warn("OpenIntuneBaseline manifest not found. Run: npm run generate:templates");
      reportFailedFile(report, "OpenIntuneBaseline/manifest.json");
      return [];
    }

    console.log(`[OIB Loader] Loading ${manifest.totalFiles} baseline policies...`);

    for (const file of manifest.files) {
      const policy = await fetchBaselinePolicyByManifestFile(file, report);
      if (policy) {
        allPolicies.push(policy);
      }
    }

    console.log(`[OIB Loader] Loaded ${allPolicies.length} baseline policies`);
  } catch (error) {
    console.error("Error fetching OpenIntuneBaseline policies:", error);
    reportFailedFile(report, "OpenIntuneBaseline");
  }

  return allPolicies;
}

export async function fetchBaselinePolicyByManifestFile(
  file: OIBManifestFile,
  report?: TemplateLoadReport
): Promise<BaselinePolicy | null> {
  const policy = await fetchOIBFile(file.path);
  if (!policy || typeof policy !== "object") {
    reportFailedFile(report, file.path);
    return null;
  }

  return transformOIBPolicy(policy as Record<string, unknown>, file);
}

const CIS_BASELINES_PATH = "/CISIntuneBaselines";
const CIS_MANIFEST_FILE = "CISIntuneBaselines/manifest.json";

/**
 * Fetch a single CIS baseline policy from local templates
 */
async function fetchCISBaselineFile(filePath: string): Promise<unknown | null> {
  return fetchEncodedJsonTemplateFile(CIS_BASELINES_PATH, filePath, "CIS baseline");
}

export interface CISBaselinePolicy {
  "@odata.type"?: string;
  displayName?: string;
  description?: string;
  _cisCategory: string;
  _cisSubcategory: string;
  _cisFilePath: string;
  [key: string]: unknown;
}

export interface CISBaselineManifestCategory {
  id: string;
  folder: string;
  name: string;
  description: string;
  count: number;
}

export interface CISBaselineManifest {
  totalFiles: number;
  categories: CISBaselineManifestCategory[];
  files: CISBaselineManifestFile[];
}

export interface CISBaselineManifestFile {
  path: string;
  category: string;
  subcategory: string;
  displayName: string;
}

interface StoredCISBaselineManifest extends Omit<CISBaselineManifest, "files"> {
  files: StoredManifestFile[];
}

function enrichCISManifestFile(file: StoredManifestFile): CISBaselineManifestFile {
  const pathParts = getManifestPathParts(file.path);

  return {
    ...file,
    category: pathParts[0] ?? "",
    subcategory: pathParts[1] ?? "",
  };
}

/**
 * Fetch the CIS baselines manifest (for category selection UI)
 */
export async function fetchCISBaselineManifest(): Promise<CISBaselineManifest | null> {
  return fetchTemplateManifest<StoredCISBaselineManifest, CISBaselineManifestFile>(
    CIS_BASELINES_PATH,
    "CIS Baselines",
    enrichCISManifestFile
  );
}

/**
 * Build CISBaselinePolicy objects from manifest file entries by fetching and transforming each policy
 */
async function loadCISPoliciesFromFiles(
  files: CISBaselineManifestFile[],
  report?: TemplateLoadReport
): Promise<CISBaselinePolicy[]> {
  const policies: CISBaselinePolicy[] = [];

  for (const file of files) {
    const policy = await fetchCISBaselinePolicyByManifestFile(file, report);
    if (policy) {
      policies.push(policy);
    }
  }

  return policies;
}

function transformCISPolicy(
  policyObj: Record<string, unknown>,
  file: CISBaselineManifestFile
): CISBaselinePolicy {
  const resolvedName =
    (policyObj.name as string) ||
    (policyObj.displayName as string) ||
    file.displayName;

  return {
    ...policyObj,
    displayName: `${getImportPrefix()}${resolvedName}`,
    name: `${getImportPrefix()}${resolvedName}`,
    _cisCategory: file.category,
    _cisSubcategory: file.subcategory,
    _cisFilePath: file.path,
    description: addHydrationMarker(policyObj.description as string | undefined),
  };
}

export async function fetchCISBaselinePolicyByManifestFile(
  file: CISBaselineManifestFile,
  report?: TemplateLoadReport
): Promise<CISBaselinePolicy | null> {
  const policy = await fetchCISBaselineFile(file.path);
  if (!policy || typeof policy !== "object") {
    reportFailedFile(report, file.path);
    return null;
  }

  return transformCISPolicy(policy as Record<string, unknown>, file);
}

/**
 * Fetch all CIS Intune Baseline policies from local templates
 */
export async function fetchCISBaselinePolicies(report?: TemplateLoadReport): Promise<CISBaselinePolicy[]> {
  try {
    const manifest = await fetchCISBaselineManifest();
    if (!manifest) {
      reportFailedFile(report, CIS_MANIFEST_FILE);
      return [];
    }
    return await loadCISPoliciesFromFiles(manifest.files, report);
  } catch (error) {
    console.error("Error fetching CIS baseline policies:", error);
    reportFailedFile(report, CIS_MANIFEST_FILE);
    return [];
  }
}

/**
 * Fetch CIS Baseline policies filtered by selected category IDs
 */
export async function fetchCISBaselinePoliciesByCategories(
  selectedCategoryIds: string[],
  report?: TemplateLoadReport
): Promise<CISBaselinePolicy[]> {
  try {
    const manifest = await fetchCISBaselineManifest();
    if (!manifest) {
      reportFailedFile(report, CIS_MANIFEST_FILE);
      return [];
    }

    const selectedCategoryIdSet = new Set(selectedCategoryIds);
    const selectedFolders = manifest.categories.reduce<string[]>((folders, category) => {
      if (selectedCategoryIdSet.has(category.id)) {
        folders.push(category.folder);
      }
      return folders;
    }, []);
    const selectedFolderSet = new Set(selectedFolders);

    const filteredFiles = manifest.files.filter(file =>
      selectedFolderSet.has(file.category)
    );

    return await loadCISPoliciesFromFiles(filteredFiles, report);
  } catch (error) {
    console.error("Error fetching CIS baseline policies:", error);
    reportFailedFile(report, CIS_MANIFEST_FILE);
    return [];
  }
}

const TEMPLATE_CACHE_PREFIX = "intune-hydration-templates-";
const templateCache = new Map<string, unknown[]>();
// Keys whose cached list came from a load with failed files. Executors may still read them for the
// current run, but the task queue must reload them instead of reusing them.
const incompleteTemplateCacheKeys = new Set<string>();
// Template names depend on the run prefix configuration, so the cache holds the templates of one
// configuration only.
let templateCacheRunPrefix = "";

function syncTemplateCacheWithRunPrefix(): void {
  const runPrefix = `${getImportPrefix()}|${isStrictPrefix()}`;
  if (runPrefix === templateCacheRunPrefix) return;
  templateCache.clear();
  incompleteTemplateCacheKeys.clear();
  templateCacheRunPrefix = runPrefix;
}

/**
 * Cache a category's template list. Pass `complete: false` when some files failed to load.
 */
export function cacheTemplates(
  category: string,
  templates: unknown[],
  options: { complete?: boolean } = {}
): void {
  syncTemplateCacheWithRunPrefix();
  const key = `${TEMPLATE_CACHE_PREFIX}${category}`;
  templateCache.set(key, templates);
  if (options.complete === false) incompleteTemplateCacheKeys.add(key);
  else incompleteTemplateCacheKeys.delete(key);
}

/**
 * Read a cached template list. With `completeOnly`, an incomplete list is treated as not cached.
 */
export function getCachedTemplates(
  category: string,
  options: { completeOnly?: boolean } = {}
): unknown[] | null {
  syncTemplateCacheWithRunPrefix();
  const key = `${TEMPLATE_CACHE_PREFIX}${category}`;
  if (options.completeOnly && incompleteTemplateCacheKeys.has(key)) return null;
  return templateCache.get(key) ?? null;
}

export function clearCategoryCache(category: string): void {
  syncTemplateCacheWithRunPrefix();
  const key = `${TEMPLATE_CACHE_PREFIX}${category}`;
  templateCache.delete(key);
  incompleteTemplateCacheKeys.delete(key);
}

export function getAllTemplateCacheKeys(): string[] {
  syncTemplateCacheWithRunPrefix();
  return Array.from(templateCache.keys());
}
