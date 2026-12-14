#!/usr/bin/env node
/**
 * Copies the templates from the IntuneHydrationKit PowerShell module into public/.
 * The module is the single source of truth. The folders that this script writes are
 * generated: do not edit them by hand.
 *
 *   npm run sync:templates                        # copy again at the pinned commit
 *   npm run sync:templates -- --ref main          # move the pin to a branch, tag, or commit
 *   npm run sync:templates -- --ref main --skip-metadata-only  # skip SHA/moduleVersion-only updates
 *   npm run sync:templates -- --source ../IntuneHydrationKit   # use a local module checkout (HEAD)
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  MODULE_CONTRACT_FILE,
  MODULE_REF_FILE,
  EXCLUDED_CATEGORIES,
  EXCLUDED_FILES,
  MODULE_REPO,
  OVERRIDES,
  OVERRIDES_DIR,
  REPO_ROOT,
  SYNCED_CATEGORIES,
  assertPathInsideCategory,
  compareOrdinal,
  hashTemplateFile,
  isSyncedFile,
  listFiles,
  listSyncedFiles,
  readCliOption,
  readJsonFile,
  readModuleRef,
  readTemplateText,
} = require("./lib/templateCatalog");
const { findTemplateDifferences } = require("./check-template-parity");
const { findStaleFiles, writeGeneratedFiles } = require("./generate-template-catalog");

const MODULE_MANIFEST = "Templates/catalog.manifest.json";

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", ...options }).trim();
}

function resolveRemoteSha(ref) {
  if (/^[a-f0-9]{40}$/.test(ref)) return ref;

  const lines = run("git", ["ls-remote", `https://github.com/${MODULE_REPO}.git`, ref]).split("\n").filter(Boolean);
  const sha = lines[0]?.split(/\s/)[0];
  if (!sha) {
    throw new Error(`${MODULE_REPO} has no branch or tag "${ref}". Use a branch, a tag, or a 40-character commit SHA.`);
  }
  return sha;
}

function downloadModule(sha) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ihk-module-"));
  const tarball = path.join(tmpDir, "module.tar.gz");
  run("curl", ["-fsSL", `https://codeload.github.com/${MODULE_REPO}/tar.gz/${sha}`, "-o", tarball]);
  run("tar", ["-xzf", tarball, "-C", tmpDir]);

  const extracted = fs.readdirSync(tmpDir, { withFileTypes: true }).find((entry) => entry.isDirectory());
  if (!extracted) throw new Error(`The archive of ${MODULE_REPO}@${sha} is empty.`);
  return { moduleDir: path.join(tmpDir, extracted.name), cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function readOibWindowsVersion(moduleDir) {
  const { oibVersion } = readJsonFile(path.join(moduleDir, "Templates/OpenIntuneBaseline/WINDOWS/PolicyManifest.json"));
  const version = typeof oibVersion === "string" ? oibVersion.trim().replace(/^v/i, "") : "";
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error(`Invalid OpenIntuneBaseline Windows version in the module: ${JSON.stringify(oibVersion)}`);
  }
  return version;
}

/**
 * Reads the template files to copy and checks them against the module manifest: each file in
 * the manifest must exist with the recorded hash, and each file on disk must be in the manifest.
 * This runs before any file in public/ changes, so a bad module tree leaves public/ as it was.
 */
function readModuleTemplates({ moduleDir, sha, manifest }) {
  return SYNCED_CATEGORIES.map((category) => {
    const sourceDir = path.join(moduleDir, "Templates", category.module);
    const expected = manifest.categories[category.module]?.files;
    if (!expected) throw new Error(`${MODULE_MANIFEST} at ${sha} has no category "${category.module}".`);

    const fix = "Run scripts/Update-TemplateCatalogManifest.ps1 in the module.";
    for (const relativePath of Object.keys(expected)) {
      assertPathInsideCategory(relativePath, `${MODULE_MANIFEST} at ${sha} (category "${category.module}")`);
    }
    const unlisted = listFiles(sourceDir).filter(
      (relativePath) => isSyncedFile(category, relativePath) && !Object.hasOwn(expected, relativePath)
    );
    if (unlisted.length > 0) {
      throw new Error(`Templates/${category.module}/${unlisted[0]} at ${sha} is not in ${MODULE_MANIFEST}. ${fix}`);
    }

    const files = Object.keys(expected)
      .filter((relativePath) => isSyncedFile(category, relativePath))
      .sort(compareOrdinal)
      .map((relativePath) => {
        const sourcePath = path.join(sourceDir, relativePath);
        if (!fs.existsSync(sourcePath)) {
          throw new Error(`Templates/${category.module}/${relativePath} is in ${MODULE_MANIFEST} but not in the module at ${sha}. ${fix}`);
        }
        const hash = hashTemplateFile(sourcePath);
        if (hash !== expected[relativePath]) {
          throw new Error(`Templates/${category.module}/${relativePath} at ${sha} does not match ${MODULE_MANIFEST}. ${fix}`);
        }
        return { relativePath, sourcePath, hash };
      });

    return { category, files };
  });
}

function hasGeneratedDrift(repoRoot) {
  try {
    return findStaleFiles(repoRoot).length > 0;
  } catch {
    return true;
  }
}

/**
 * Replaces the generated template folders in `repoRoot` with the module templates in `moduleDir`,
 * records `sha` as the pinned commit, and writes the generated lists. Each template is written
 * as UTF-8 without BOM: the text does not change, so the hash stays equal to the module manifest.
 * When `skipMetadataOnly` is true and the new module manifest has zero parity differences (other
 * than `moduleVersion` and commit SHA), zero `.windows-version` change, and zero stale generated
 * files, leaves all files untouched and returns `skipped: true`.
 * Returns the added, removed, and changed files (paths relative to public/).
 */
function syncFromModule({
  moduleDir,
  sha,
  repoRoot = REPO_ROOT,
  overrides = OVERRIDES,
  overridesDir = OVERRIDES_DIR,
  excludedFiles = EXCLUDED_FILES,
  excludedCategories = EXCLUDED_CATEGORIES,
  skipMetadataOnly = false,
}) {
  const manifestPath = path.join(moduleDir, MODULE_MANIFEST);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `${MODULE_REPO}@${sha} has no ${MODULE_MANIFEST}. Pin a module commit that contains it: \`npm run sync:templates -- --ref main\`.`
    );
  }

  const manifest = readJsonFile(manifestPath);
  const moduleTemplates = readModuleTemplates({ moduleDir, sha, manifest });
  const windowsVersion = readOibWindowsVersion(moduleDir);
  const publicDir = path.join(repoRoot, "public");

  const modulePaths = new Set(
    moduleTemplates.flatMap(({ category, files }) => files.map((file) => `${category.dest}/${file.relativePath}`))
  );
  for (const override of overrides) {
    if (!modulePaths.has(override.path)) {
      throw new Error(
        `The override for public/${override.path} has no module file at ${sha}. Remove it from OVERRIDES in scripts/lib/templateCatalog.js and from templates/overrides/.`
      );
    }
  }

  const changes = { added: [], removed: [], changed: [] };
  const plannedCategories = moduleTemplates.map(({ category, files }) => {
    const destDir = path.join(publicDir, category.dest);
    const before = new Map(
      listSyncedFiles(category, publicDir).map((relativePath) => [relativePath, hashTemplateFile(path.join(destDir, relativePath))])
    );
    const plannedFiles = files.map(({ relativePath, sourcePath, hash }) => {
      const override = overrides.find((entry) => entry.path === `${category.dest}/${relativePath}`);
      const effectiveSource = override ? path.join(overridesDir, override.override) : sourcePath;
      const effectiveHash = override ? hashTemplateFile(effectiveSource) : hash;

      if (!before.has(relativePath)) changes.added.push(`${category.dest}/${relativePath}`);
      else if (before.get(relativePath) !== effectiveHash) changes.changed.push(`${category.dest}/${relativePath}`);
      before.delete(relativePath);

      return { relativePath, effectiveSource };
    });
    changes.removed.push(...[...before.keys()].map((relativePath) => `${category.dest}/${relativePath}`));
    return { destDir, plannedFiles };
  });

  const windowsVersionPath = path.join(publicDir, "IntuneTemplates/OpenIntuneBaseline/.windows-version");
  const windowsVersionChanged =
    !fs.existsSync(windowsVersionPath) || fs.readFileSync(windowsVersionPath, "utf8").trim() !== windowsVersion;

  const contractPath = path.join(repoRoot, MODULE_CONTRACT_FILE);
  if (skipMetadataOnly && !windowsVersionChanged && !hasGeneratedDrift(repoRoot) && fs.existsSync(contractPath)) {
    const currentContract = readJsonFile(contractPath);
    // Run the full parity check (templates, overrides, excluded files/categories,
    // unknown categories, and functional contract fields) ignoring only moduleVersion.
    const parityDiffs = findTemplateDifferences({
      manifest: { ...manifest, moduleVersion: currentContract.moduleVersion },
      repoRoot,
      overrides,
      overridesDir,
      excludedFiles,
      excludedCategories,
    });
    if (parityDiffs.length === 0) {
      return { ...changes, skipped: true };
    }
  }

  for (const { destDir, plannedFiles } of plannedCategories) {
    fs.rmSync(destDir, { recursive: true, force: true });
    for (const { relativePath, effectiveSource } of plannedFiles) {
      const destPath = path.join(destDir, relativePath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, readTemplateText(effectiveSource));
    }
  }

  fs.writeFileSync(windowsVersionPath, `${windowsVersion}\n`);
  fs.writeFileSync(path.join(publicDir, MODULE_REF_FILE), `${sha}\n`);

  fs.mkdirSync(path.dirname(contractPath), { recursive: true });
  fs.writeFileSync(
    contractPath,
    `${JSON.stringify(
      {
        moduleVersion: manifest.moduleVersion,
        importKeys: manifest.importKeys,
        graphScopes: manifest.graphScopes,
        win32Upload: manifest.win32Upload,
      },
      null,
      2
    )}\n`
  );

  writeGeneratedFiles(repoRoot);
  return { ...changes, skipped: false };
}

function main() {
  const source = readCliOption("--source");
  const ref = readCliOption("--ref");
  const skipMetadataOnly = process.argv.includes("--skip-metadata-only");
  if (source && ref) throw new Error("Use --source or --ref, not both.");

  let moduleDir;
  let sha;
  let cleanup = () => {};

  if (source) {
    moduleDir = path.resolve(source);
    if (run("git", ["-C", moduleDir, "status", "--porcelain", "--", "Templates"])) {
      throw new Error(`${moduleDir} has uncommitted changes in Templates/. Commit them first: the pin must be a commit.`);
    }
    sha = run("git", ["-C", moduleDir, "rev-parse", "HEAD"]);
  } else {
    const pinned = readModuleRef();
    if (!ref && !pinned) {
      throw new Error(`public/${MODULE_REF_FILE} does not exist. Run \`npm run sync:templates -- --ref main\`.`);
    }
    sha = ref ? resolveRemoteSha(ref) : pinned;
    ({ moduleDir, cleanup } = downloadModule(sha));
  }

  try {
    const changes = syncFromModule({ moduleDir, sha, skipMetadataOnly });
    if (changes.skipped) {
      console.log(`Templates and module contract already match ${MODULE_REPO}@${sha}; skipping metadata-only update.`);
      return;
    }
    console.log(`Templates match ${MODULE_REPO}@${sha}.`);
    console.log(`Added ${changes.added.length}, removed ${changes.removed.length}, changed ${changes.changed.length}.`);
    for (const file of changes.added) console.log(`  + ${file}`);
    for (const file of changes.removed) console.log(`  - ${file}`);
    for (const file of changes.changed) console.log(`  ~ ${file}`);
    for (const override of OVERRIDES) console.log(`  override kept: ${override.path} (${override.reason})`);
    for (const excluded of EXCLUDED_FILES) console.log(`  not copied: ${excluded.path} (${excluded.reason})`);
    for (const excluded of EXCLUDED_CATEGORIES) console.log(`  not copied: module category ${excluded.module} (${excluded.reason})`);
  } finally {
    cleanup();
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Template sync failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { syncFromModule };
