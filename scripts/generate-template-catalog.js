#!/usr/bin/env node
/**
 * Generates the file lists and counts that the app reads, from the template files in public/.
 * It does not use the network.
 *
 *   node scripts/generate-template-catalog.js          # write the generated files
 *   node scripts/generate-template-catalog.js --check  # exit 1 when a generated file is stale
 */
const fs = require("fs");
const path = require("path");

const {
  MODULE_REF_FILE,
  OIB_IMPORT_FOLDERS,
  REPO_ROOT,
  SYNCED_CATEGORIES,
  listSyncedFiles,
  readJsonFile,
  readModuleRef,
} = require("./lib/templateCatalog");

const OIB_DEST = "IntuneTemplates/OpenIntuneBaseline";
const CIS_DEST = "CISIntuneBaselines";
const CATALOG_OUTPUT = "templates/generated/templateCatalog.json";

const OIB_PLATFORM_NAMES = {
  WINDOWS: "Windows",
  MACOS: "macOS",
  IOS: "iOS/iPadOS",
  BYOD: "BYOD (Bring Your Own Device)",
  WINDOWS365: "Windows 365 Cloud PC",
};

const OIB_POLICY_TYPE_FOLDERS = [
  "SettingsCatalog",
  "CompliancePolicies",
  "AppProtection",
  "DeviceConfiguration",
  "UpdatePolicies",
  "DriverUpdateProfiles",
];

const CIS_CATEGORIES = {
  "1.0 - Android Benchmarks": {
    id: "cis-android",
    name: "Android Benchmarks",
    description: "Android Enterprise and compliance policies",
  },
  "2.0 - Apple Benchmarks": {
    id: "cis-apple",
    name: "Apple Benchmarks",
    description: "macOS and iOS security configurations",
  },
  "3.0 - Browser Benchmarks": {
    id: "cis-browser",
    name: "Browser Benchmarks",
    description: "Chrome and Edge browser security settings",
  },
  "4.0 - CIS Benchmarks": {
    id: "cis-windows-cis",
    name: "CIS Windows 11 Benchmarks",
    description: "CIS security benchmarks for Windows 11 and macOS",
  },
  "5.0 - Linux Benchmarks": {
    id: "cis-linux",
    name: "Linux Benchmarks",
    description: "Linux compliance policies",
  },
  "6.0 - Microsoft Endpoint Security Benchmarks": {
    id: "cis-endpoint-security",
    name: "Microsoft Endpoint Security",
    description: "Endpoint Security antivirus and firewall policies",
  },
  "7.0 - Visual Studio Benchmarks": {
    id: "cis-visual-studio",
    name: "Visual Studio Benchmarks",
    description: "Visual Studio and VS Code security settings",
  },
  "8.0 - Windows 11 Benchmarks": {
    id: "cis-windows-11",
    name: "Windows 11 Benchmarks",
    description: "Windows 11 BitLocker, Edge, and M365 Apps settings",
  },
  "9.0 - Windows Cloud PC and AVD": {
    id: "cis-cloud-pc",
    name: "Windows Cloud PC & AVD",
    description: "Azure Virtual Desktop and Windows 365 policies",
  },
};

function category(dest) {
  return SYNCED_CATEGORIES.find((entry) => entry.dest === dest);
}

function fileDisplayName(relativePath) {
  return path.posix.basename(relativePath).replace(/\.json$/, "");
}

function compareBy(...keys) {
  return (a, b) => {
    for (const key of keys) {
      const order = a[key].localeCompare(b[key], "en");
      if (order !== 0) return order;
    }
    return 0;
  };
}

function countBy(items, key) {
  const counts = new Map();
  for (const item of items) counts.set(item[key], (counts.get(item[key]) ?? 0) + 1);
  return counts;
}

function requireModuleRef(publicDir) {
  const moduleRef = readModuleRef(publicDir);
  if (!moduleRef) throw new Error(`public/${MODULE_REF_FILE} does not exist. Run \`npm run sync:templates -- --ref main\`.`);
  return moduleRef;
}

function buildOibManifest(publicDir) {
  const files = listSyncedFiles(category(OIB_DEST), publicDir)
    .filter((relativePath) => OIB_IMPORT_FOLDERS.includes(relativePath.split("/")[1]))
    .map((relativePath) => {
      const parts = relativePath.split("/");
      return {
        path: relativePath,
        platform: parts[0],
        policyType: parts.slice(1, -1).find((part) => OIB_POLICY_TYPE_FOLDERS.includes(part)) ?? "",
        displayName: fileDisplayName(relativePath),
      };
    })
    .sort(compareBy("platform", "policyType", "displayName"));

  const windowsVersion = fs.readFileSync(path.join(publicDir, OIB_DEST, ".windows-version"), "utf8").trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(windowsVersion)) {
    throw new Error(`Invalid OpenIntuneBaseline Windows version: ${JSON.stringify(windowsVersion)}`);
  }

  return {
    sourceSha: requireModuleRef(publicDir),
    windowsVersion,
    totalFiles: files.length,
    platforms: [...countBy(files, "platform")].map(([id, count]) => ({
      id,
      name: OIB_PLATFORM_NAMES[id] ?? id,
      count,
    })),
    files: files.map((file) => ({ path: file.path, displayName: file.displayName })),
  };
}

function buildCisManifest(publicDir) {
  const files = listSyncedFiles(category(CIS_DEST), publicDir)
    .map((relativePath) => {
      const parts = relativePath.split("/");
      return {
        path: relativePath,
        category: parts[0],
        subcategory: parts[1] ?? "",
        displayName: fileDisplayName(relativePath),
      };
    })
    .sort(compareBy("category", "subcategory", "displayName"));

  const categories = [...countBy(files, "category")].map(([folder, count]) => {
    const known = CIS_CATEGORIES[folder];
    if (!known) {
      throw new Error(
        `Unknown CIS category folder "${folder}". Add its id, name, and description to CIS_CATEGORIES in scripts/generate-template-catalog.js and to CISCategoryId in types/hydration.ts.`
      );
    }
    return { id: known.id, folder, name: known.name, description: known.description, count };
  });

  return {
    totalFiles: files.length,
    categories,
    files: files.map((file) => ({ path: file.path, displayName: file.displayName })),
  };
}

/** The JSON templates of a category. Bundled files (remediation scripts) are not listed. */
function listCategoryPaths(publicDir, dest) {
  const folder = dest.replace(/^IntuneTemplates\//, "");
  return listSyncedFiles(category(dest), publicDir)
    .filter((relativePath) => relativePath.endsWith(".json"))
    .map((relativePath) => `${folder}/${relativePath}`);
}

/** Files that hold a list (groups, filters): path and number of items. */
function listCategoryItemCounts(publicDir, dest, listKey) {
  return listCategoryPaths(publicDir, dest).map((templatePath) => {
    const items = readJsonFile(path.join(publicDir, "IntuneTemplates", templatePath))[listKey];
    if (!Array.isArray(items)) {
      throw new Error(`public/IntuneTemplates/${templatePath} has no "${listKey}" array.`);
    }
    return { path: templatePath, count: items.length };
  });
}

function buildTemplateCatalog(publicDir, cisManifest) {
  return {
    dynamicGroups: listCategoryItemCounts(publicDir, "IntuneTemplates/DynamicGroups", "groups"),
    staticGroups: listCategoryItemCounts(publicDir, "IntuneTemplates/StaticGroups", "groups"),
    filters: listCategoryItemCounts(publicDir, "IntuneTemplates/Filters", "filters"),
    compliance: listCategoryPaths(publicDir, "IntuneTemplates/Compliance"),
    conditionalAccess: listCategoryPaths(publicDir, "IntuneTemplates/ConditionalAccess"),
    appProtection: listCategoryPaths(publicDir, "IntuneTemplates/AppProtection"),
    enrollment: listCategoryPaths(publicDir, "IntuneTemplates/Enrollment"),
    notification: listCategoryPaths(publicDir, "IntuneTemplates/Notifications"),
    appleUpdates: listCategoryPaths(publicDir, "IntuneTemplates/AppleUpdates"),
    remediations: listCategoryPaths(publicDir, "IntuneTemplates/Remediations"),
    securityBaselines: listCategoryPaths(publicDir, "IntuneTemplates/SecurityBaselines"),
    endpointPrivilegeManagement: listCategoryPaths(publicDir, "IntuneTemplates/EndpointPrivilegeManagement"),
    maintenanceWindows: listCategoryPaths(publicDir, "IntuneTemplates/MaintenanceWindows"),
    windowsUpdates: listCategoryPaths(publicDir, "IntuneTemplates/WindowsUpdates"),
    cloudPki: listCategoryPaths(publicDir, "IntuneTemplates/Certificates"),
    cisBaseline: {
      totalFiles: cisManifest.totalFiles,
      categories: cisManifest.categories.map(({ id, name, description, count }) => ({
        id,
        name,
        description,
        count,
      })),
    },
  };
}

/** Generated file (relative to the repository root) -> content. */
function buildGeneratedFiles(repoRoot = REPO_ROOT) {
  const publicDir = path.join(repoRoot, "public");
  const cisManifest = buildCisManifest(publicDir);
  const toText = (value) => `${JSON.stringify(value, null, 2)}\n`;

  return new Map([
    [`public/${OIB_DEST}/manifest.json`, toText(buildOibManifest(publicDir))],
    [`public/${CIS_DEST}/manifest.json`, toText(cisManifest)],
    [CATALOG_OUTPUT, toText(buildTemplateCatalog(publicDir, cisManifest))],
  ]);
}

function findStaleFiles(repoRoot = REPO_ROOT) {
  const stale = [];
  for (const [relativePath, content] of buildGeneratedFiles(repoRoot)) {
    const filePath = path.join(repoRoot, relativePath);
    const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n") : null;
    if (current !== content) stale.push(relativePath);
  }
  return stale;
}

function writeGeneratedFiles(repoRoot = REPO_ROOT) {
  const written = [];
  for (const [relativePath, content] of buildGeneratedFiles(repoRoot)) {
    const filePath = path.join(repoRoot, relativePath);
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n") === content) continue;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    written.push(relativePath);
  }
  return written;
}

function staleMessage(stale) {
  return (
    `Generated template files do not match the template files in public/: ${stale.join(", ")}. ` +
    "Run `npm run generate:templates` and commit the result (do not edit these files by hand)."
  );
}

function main() {
  if (process.argv.includes("--check")) {
    const stale = findStaleFiles();
    if (stale.length > 0) {
      console.error(staleMessage(stale));
      process.exit(1);
    }
    console.log("Generated template files are current.");
    return;
  }

  const written = writeGeneratedFiles();
  console.log(written.length > 0 ? `Updated: ${written.join(", ")}` : "Generated template files are current.");
}

if (require.main === module) main();

module.exports = { MODULE_REF_FILE, buildGeneratedFiles, findStaleFiles, staleMessage, writeGeneratedFiles };
