#!/usr/bin/env node
/**
 * Fails when the templates in public/ differ from the IntuneHydrationKit PowerShell module.
 *
 *   node scripts/check-template-parity.js             # compare with the pinned module commit
 *   node scripts/check-template-parity.js --ref main  # compare with a module branch, tag, or commit
 *   node scripts/check-template-parity.js --manifest <file>   # compare with a local catalog manifest
 *   node scripts/check-template-parity.js --repo-root <dir>   # check a different checkout of this app
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const {
  EXCLUDED_CATEGORIES,
  EXCLUDED_FILES,
  MODULE_REPO,
  OVERRIDES,
  OVERRIDES_DIR,
  REPO_ROOT,
  SYNCED_CATEGORIES,
  hashTemplateFile,
  isUtf16File,
  isSyncedFile,
  listFiles,
  listSyncedFiles,
  readJsonFile,
  readModuleRef,
} = require("./lib/templateCatalog");
const { findStaleFiles } = require("./generate-template-catalog");

const DEFAULT_SCOPE_TAG = "0";
const MODULE_CONTRACT = "templates/generated/moduleContract.json";

function findScopeTags(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) findScopeTags(item, found);
  } else if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (key === "roleScopeTagIds") found.push(nested);
      else findScopeTags(nested, found);
    }
  }
  return found;
}

/** Template files (relative to public/) that have a scope tag other than the Default scope tag. */
function findNonDefaultScopeTags(publicDir) {
  const problems = [];
  for (const root of ["IntuneTemplates", "CISIntuneBaselines"]) {
    for (const relativePath of listFiles(path.join(publicDir, root))) {
      if (!relativePath.endsWith(".json")) continue;
      const tags = findScopeTags(readJsonFile(path.join(publicDir, root, relativePath))).flat();
      const bad = [...new Set(tags.filter((tag) => tag !== DEFAULT_SCOPE_TAG))];
      if (bad.length > 0) problems.push(`${root}/${relativePath} has roleScopeTagIds ${JSON.stringify(bad)}`);
    }
  }
  return problems;
}

/**
 * Compares the template files in `repoRoot` with a module catalog manifest.
 * Returns one line for each difference; an empty list means that the files match.
 */
function findTemplateDifferences({
  manifest,
  repoRoot = REPO_ROOT,
  overrides = OVERRIDES,
  overridesDir = OVERRIDES_DIR,
  excludedFiles = EXCLUDED_FILES,
  excludedCategories = EXCLUDED_CATEGORIES,
}) {
  const publicDir = path.join(repoRoot, "public");
  const differences = [];

  for (const category of SYNCED_CATEGORIES) {
    const moduleFiles = manifest.categories[category.module]?.files;
    if (!moduleFiles) {
      differences.push(`module category ${category.module} is missing from the module manifest`);
      continue;
    }

    const expected = Object.keys(moduleFiles).filter((relativePath) => isSyncedFile(category, relativePath));
    const local = new Set(listSyncedFiles(category, publicDir));

    for (const relativePath of expected) {
      const publicPath = `${category.dest}/${relativePath}`;
      if (!local.delete(relativePath)) {
        differences.push(`missing: ${publicPath}`);
        continue;
      }

      if (isUtf16File(path.join(publicDir, publicPath))) differences.push(`not UTF-8: ${publicPath}`);

      const localHash = hashTemplateFile(path.join(publicDir, publicPath));
      const override = overrides.find((entry) => entry.path === publicPath);
      if (!override) {
        if (localHash !== moduleFiles[relativePath]) differences.push(`changed: ${publicPath}`);
        continue;
      }

      const overrideHash = hashTemplateFile(path.join(overridesDir, override.override));
      if (overrideHash === moduleFiles[relativePath]) {
        differences.push(
          `override equal to the module: ${publicPath} (remove it from OVERRIDES in scripts/lib/templateCatalog.js and from templates/overrides/)`
        );
      } else if (localHash !== overrideHash) {
        differences.push(`changed: ${publicPath} (differs from templates/overrides/${override.override})`);
      }
    }

    for (const relativePath of local) differences.push(`not in the module: ${category.dest}/${relativePath}`);

    for (const override of overrides) {
      if (!override.path.startsWith(`${category.dest}/`)) continue;
      if (!expected.includes(override.path.slice(category.dest.length + 1))) {
        differences.push(
          `override has no module file: ${override.path} (remove it from OVERRIDES in scripts/lib/templateCatalog.js and from templates/overrides/)`
        );
      }
    }

    for (const excluded of excludedFiles) {
      if (!excluded.path.startsWith(`${category.dest}/`)) continue;
      if (!(excluded.path.slice(category.dest.length + 1) in moduleFiles)) {
        differences.push(
          `excluded file is not in the module: ${excluded.path} (remove it from EXCLUDED_FILES in scripts/lib/templateCatalog.js)`
        );
      }
    }
  }

  const known = new Set([...SYNCED_CATEGORIES, ...excludedCategories].map((category) => category.module));
  for (const name of Object.keys(manifest.categories)) {
    if (!known.has(name)) {
      differences.push(
        `module category ${name} is not synced and not excluded (add it to SYNCED_CATEGORIES or, with a reason, to EXCLUDED_CATEGORIES in scripts/lib/templateCatalog.js)`
      );
    }
  }

  for (const excluded of excludedCategories) {
    if (!(excluded.module in manifest.categories)) {
      differences.push(
        `excluded category is not in the module: ${excluded.module} (remove it from EXCLUDED_CATEGORIES in scripts/lib/templateCatalog.js)`
      );
    }
    for (const relativePath of listFiles(path.join(publicDir, excluded.dest))) {
      differences.push(
        `not offered by the web app: ${excluded.dest}/${relativePath} (delete it; module category ${excluded.module} is in EXCLUDED_CATEGORIES in scripts/lib/templateCatalog.js)`
      );
    }
  }

  const contractPath = path.join(repoRoot, MODULE_CONTRACT);
  const contract = fs.existsSync(contractPath) ? readJsonFile(contractPath) : null;
  const expectedContract = {
    moduleVersion: manifest.moduleVersion,
    importKeys: manifest.importKeys,
    graphScopes: manifest.graphScopes,
    win32Upload: manifest.win32Upload,
  };
  if (JSON.stringify(contract) !== JSON.stringify(expectedContract)) differences.push(`changed: ${MODULE_CONTRACT}`);

  return differences;
}

function divergenceMessage(ref, differences) {
  return (
    `WebApp templates diverge from ${MODULE_REPO}@${ref}:\n` +
    differences.map((difference) => `  - ${difference}`).join("\n") +
    "\nRun `npm run sync:templates` (do not edit public/IntuneTemplates or public/CISIntuneBaselines by hand)." +
    " To take a newer module commit, run `npm run sync:templates -- --ref main`."
  );
}

function scopeTagMessage(problems) {
  return (
    "Templates must use only the Default scope tag (\"0\"); other IDs show as \"Scope tag deleted\" in a hydrated tenant:\n" +
    problems.map((problem) => `  - ${problem}`).join("\n") +
    "\nCorrect the template in the IntuneHydrationKit module, then run `npm run sync:templates -- --ref main`."
  );
}

function readOption(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

function fetchModuleManifest(ref) {
  const url = `https://raw.githubusercontent.com/${MODULE_REPO}/${ref}/Templates/catalog.manifest.json`;
  try {
    return JSON.parse(execFileSync("curl", ["-fsSL", url], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  } catch {
    throw new Error(
      `Could not read Templates/catalog.manifest.json from ${MODULE_REPO}@${ref}. Pin a module commit that contains it: \`npm run sync:templates -- --ref main\`.`
    );
  }
}

function main() {
  const repoRoot = path.resolve(readOption("--repo-root") ?? REPO_ROOT);
  const manifestFile = readOption("--manifest");
  const ref = readOption("--ref") ?? readModuleRef(path.join(repoRoot, "public"));
  if (!ref && !manifestFile) {
    throw new Error("public/IntuneTemplates/.module-ref does not exist. Run `npm run sync:templates -- --ref main`.");
  }

  const manifest = manifestFile ? readJsonFile(manifestFile) : fetchModuleManifest(ref);
  const label = ref ?? manifestFile;
  const failures = [];

  const differences = findTemplateDifferences({ manifest, repoRoot });
  if (differences.length > 0) failures.push(divergenceMessage(label, differences));

  const scopeTagProblems = findNonDefaultScopeTags(path.join(repoRoot, "public"));
  if (scopeTagProblems.length > 0) failures.push(scopeTagMessage(scopeTagProblems));

  try {
    const stale = findStaleFiles(repoRoot);
    if (stale.length > 0) {
      failures.push(
        `Generated template files are stale: ${stale.join(", ")}. Run \`npm run generate:templates\` and commit the result.`
      );
    }
  } catch (error) {
    failures.push(`Generated template files could not be checked: ${error.message}`);
  }

  if (failures.length > 0) {
    console.error(failures.join("\n\n"));
    process.exit(1);
  }
  console.log(`Templates match ${MODULE_REPO}@${label} (module ${manifest.moduleVersion}).`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Template parity check failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { divergenceMessage, findNonDefaultScopeTags, findTemplateDifferences, scopeTagMessage };
