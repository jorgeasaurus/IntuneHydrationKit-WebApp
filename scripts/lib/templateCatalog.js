/**
 * Shared rules for the templates that come from the IntuneHydrationKit PowerShell module.
 * The sync script, the generator, and the parity check all use this file, so the rules
 * cannot differ between them.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MODULE_REPO = "jorgeasaurus/IntuneHydrationKit";
const REPO_ROOT = path.join(__dirname, "../..");
const PUBLIC_DIR = path.join(REPO_ROOT, "public");
const MODULE_REF_FILE = "IntuneTemplates/.module-ref";
const MODULE_CONTRACT_FILE = "templates/generated/moduleContract.json";

/** The module imports an OpenIntuneBaseline file only when its second folder is one of these. */
const OIB_IMPORT_FOLDERS = ["IntuneManagement", "AppProtection"];

/**
 * Module template category -> folder in public/. Each destination folder is generated:
 * the sync replaces it fully. Each module category must be here or in EXCLUDED_CATEGORIES.
 */
const SYNCED_CATEGORIES = [
  { module: "AppProtection", dest: "IntuneTemplates/AppProtection" },
  { module: "AppleUpdates", dest: "IntuneTemplates/AppleUpdates" },
  { module: "Certificates", dest: "IntuneTemplates/Certificates" },
  { module: "Compliance", dest: "IntuneTemplates/Compliance" },
  { module: "ConditionalAccess", dest: "IntuneTemplates/ConditionalAccess" },
  { module: "DynamicGroups", dest: "IntuneTemplates/DynamicGroups" },
  { module: "EndpointPrivilegeManagement", dest: "IntuneTemplates/EndpointPrivilegeManagement" },
  { module: "Enrollment", dest: "IntuneTemplates/Enrollment" },
  { module: "Filters", dest: "IntuneTemplates/Filters" },
  { module: "MaintenanceWindows", dest: "IntuneTemplates/MaintenanceWindows" },
  { module: "Notifications", dest: "IntuneTemplates/Notifications" },
  // Each remediation folder bundles its policy JSON with the detection and remediation scripts.
  { module: "Remediations", dest: "IntuneTemplates/Remediations", extensions: [".json", ".ps1"] },
  { module: "SecurityBaselines", dest: "IntuneTemplates/SecurityBaselines" },
  { module: "StaticGroups", dest: "IntuneTemplates/StaticGroups" },
  { module: "WindowsUpdates", dest: "IntuneTemplates/WindowsUpdates" },
  {
    module: "OpenIntuneBaseline",
    dest: "IntuneTemplates/OpenIntuneBaseline",
    include: (relativePath) => OIB_IMPORT_FOLDERS.includes(relativePath.split("/")[1]),
    generated: ["manifest.json"],
  },
  { module: "CISBaselines", dest: "CISIntuneBaselines", generated: ["manifest.json"] },
];

/**
 * Files in templates/overrides/ replace the module file with the same path below public/.
 * Each entry is a known difference from the module and must name its reason. The parity
 * check fails when an override is equal to the module file, so an override cannot stay
 * after the module is corrected.
 */
const OVERRIDES_DIR = path.join(REPO_ROOT, "templates/overrides");
const OVERRIDES = [];

/**
 * Module template files that the web app does not offer. Each entry is a known difference
 * from the module and must name its reason.
 */
const EXCLUDED_FILES = [
  {
    path: "IntuneTemplates/ConditionalAccess/Secure account recovery with identity verification (Preview).json",
    reason:
      "Needs tenant authorization for the AccountRecovery private preview. The module ships the file but always skips it at import; the web app removed it in 2.x (CHANGELOG, Removed).",
  },
  {
    path: "IntuneTemplates/Enrollment/iOS-ADE-Enrollment-Profile.json",
    reason: "The web app has no Apple ADE enrollment profile support yet. Support is tracked in issue #232.",
  },
  {
    path: "IntuneTemplates/Enrollment/macOS-ADE-Enrollment-Profile.json",
    reason: "The web app has no Apple ADE enrollment profile support yet. Support is tracked in issue #232.",
  },
];

/**
 * Module template categories that the web app does not offer. The sync copies none of
 * their files and the parity check fails when `dest` has files. Each entry is a known
 * difference from the module and must name its reason.
 */
const EXCLUDED_CATEGORIES = [
  {
    module: "MobileApps",
    dest: "IntuneTemplates/MobileApps",
    reason:
      "The web app offers Win32 apps only, from templates/win32Apps.ts and templates/wingetApps.json. No code loads the module's Store, Microsoft 365, macOS, or WinGet app templates.",
  },
];

/** File extensions that the sync copies for a category. Most categories hold JSON only. */
function hasSyncedExtension(category, relativePath) {
  return (category.extensions ?? [".json"]).some((extension) => relativePath.endsWith(extension));
}

function isSyncedFile(category, relativePath) {
  return (
    hasSyncedExtension(category, relativePath) &&
    (category.include?.(relativePath) ?? true) &&
    !EXCLUDED_FILES.some((entry) => entry.path === `${category.dest}/${relativePath}`)
  );
}

function compareOrdinal(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Relative paths (with "/") of all files below a folder, without dot files, in ordinal order. */
function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];

  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(fullPath, base));
    else if (entry.isFile()) files.push(path.relative(base, fullPath).split(path.sep).join("/"));
  }
  return files.sort(compareOrdinal);
}

/** The template files in a public/ folder that the sync owns (generated files excluded). */
function listSyncedFiles(category, publicDir = PUBLIC_DIR) {
  const generated = new Set(category.generated ?? []);
  return listFiles(path.join(publicDir, category.dest)).filter(
    (relativePath) => hasSyncedExtension(category, relativePath) && !generated.has(relativePath)
  );
}

function isUtf16(buffer) {
  return buffer[0] === 0xff && buffer[1] === 0xfe;
}

function decodeText(buffer) {
  if (isUtf16(buffer)) {
    return new TextDecoder("utf-16le", { ignoreBOM: true }).decode(buffer.subarray(2));
  }
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(3));
  }
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer);
}

/** The text of a template file, without BOM. The file can be UTF-8 or UTF-16 LE with BOM. */
function readTemplateText(filePath) {
  return decodeText(fs.readFileSync(filePath));
}

function readJsonFile(filePath) {
  return JSON.parse(readTemplateText(filePath));
}

/** The browser reads the templates as UTF-8, so a UTF-16 file in public/ does not load. */
function isUtf16File(filePath) {
  return isUtf16(fs.readFileSync(filePath));
}

/**
 * Stops when a path from the module manifest can point out of its category folder:
 * the sync joins this path to folders in the module tree and in public/.
 */
function assertPathInsideCategory(relativePath, source) {
  const unsafe =
    relativePath.includes("\\") ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    relativePath.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
  if (unsafe) {
    throw new Error(`${source} lists the path ${JSON.stringify(relativePath)}, which is not a path below its category folder.`);
  }
}

/**
 * The same hash as Templates/catalog.manifest.json in the module: SHA-256 of the text as
 * UTF-8 without BOM and with LF line endings.
 */
function hashTemplateFile(filePath) {
  const text = readTemplateText(filePath).replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function readModuleRef(publicDir = PUBLIC_DIR) {
  const refPath = path.join(publicDir, MODULE_REF_FILE);
  if (!fs.existsSync(refPath)) return null;

  const ref = fs.readFileSync(refPath, "utf8").trim();
  if (!/^[a-f0-9]{40}$/.test(ref)) {
    throw new Error(`public/${MODULE_REF_FILE} must contain a 40-character commit SHA. Run \`npm run sync:templates -- --ref main\`.`);
  }
  return ref;
}

function readCliOption(name, argv = process.argv) {
  const index = argv.indexOf(name);
  if (index === -1) return null;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

module.exports = {
  EXCLUDED_CATEGORIES,
  EXCLUDED_FILES,
  MODULE_CONTRACT_FILE,
  MODULE_REF_FILE,
  MODULE_REPO,
  OIB_IMPORT_FOLDERS,
  OVERRIDES,
  OVERRIDES_DIR,
  PUBLIC_DIR,
  REPO_ROOT,
  SYNCED_CATEGORIES,
  assertPathInsideCategory,
  compareOrdinal,
  hashTemplateFile,
  isSyncedFile,
  isUtf16File,
  listFiles,
  listSyncedFiles,
  readCliOption,
  readJsonFile,
  readModuleRef,
  readTemplateText,
};
