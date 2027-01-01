// @vitest-environment node
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createModule, MODULE_FILES, SHA, tempDir, write } from "@/__tests__/helpers/moduleFixture";
import {
  divergenceMessage,
  findNonDefaultScopeTags,
  findTemplateDifferences,
  scopeTagMessage,
} from "@/scripts/check-template-parity";
import { EXCLUDED_CATEGORIES, PUBLIC_DIR, readJsonFile } from "@/scripts/lib/templateCatalog";
import { syncFromModule } from "@/scripts/sync-templates";

const CA_FILE = "IntuneTemplates/ConditionalAccess/Block legacy authentication.json";

function syncedRepo(files: Record<string, string> = MODULE_FILES) {
  const moduleDir = createModule(files);
  const repoRoot = tempDir();
  syncFromModule({ moduleDir, sha: SHA, repoRoot, overrides: [] });
  const manifest = readJsonFile(path.join(moduleDir, "Templates/catalog.manifest.json"));
  const differences = (options: Record<string, unknown> = {}) =>
    findTemplateDifferences({ manifest, repoRoot, overrides: [], excludedFiles: [], ...options });
  return { manifest, repoRoot, differences };
}

describe("shipped templates", () => {
  it("use only the Default scope tag", () => {
    const problems = findNonDefaultScopeTags(PUBLIC_DIR);
    expect(problems, scopeTagMessage(problems)).toEqual([]);
  });
});

describe("findNonDefaultScopeTags", () => {
  it("reports a template with a scope tag ID from a source tenant", () => {
    const repoRoot = tempDir();
    write(repoRoot, "public/CISIntuneBaselines/Edge/Policy.json", '{"roleScopeTagIds":["2"]}');
    write(repoRoot, "public/IntuneTemplates/Compliance/Default.json", '{"roleScopeTagIds":["0"]}');
    write(repoRoot, "public/IntuneTemplates/Compliance/None.json", '{"roleScopeTagIds":[]}');

    const problems = findNonDefaultScopeTags(path.join(repoRoot, "public"));

    expect(problems).toEqual(['CISIntuneBaselines/Edge/Policy.json has roleScopeTagIds ["2"]']);
    expect(scopeTagMessage(problems)).toContain("npm run sync:templates -- --ref main");
  });
});

describe("findTemplateDifferences", () => {
  it("finds no difference after a sync", () => {
    expect(syncedRepo().differences()).toEqual([]);
  });

  it("reports a changed or missing remediation script", () => {
    const { repoRoot, differences } = syncedRepo();
    write(repoRoot, "public/IntuneTemplates/Remediations/Windows-Time-Sync/detect.ps1", "exit 1");
    rmSync(path.join(repoRoot, "public/IntuneTemplates/Remediations/Windows-Time-Sync/remediate.ps1"));
    write(repoRoot, "public/IntuneTemplates/Remediations/Windows-Time-Sync/extra.ps1", "exit 0");

    expect(differences()).toEqual([
      "changed: IntuneTemplates/Remediations/Windows-Time-Sync/detect.ps1",
      "missing: IntuneTemplates/Remediations/Windows-Time-Sync/remediate.ps1",
      "not in the module: IntuneTemplates/Remediations/Windows-Time-Sync/extra.ps1",
    ]);
  });

  it("does not compare script files in a category that holds JSON only", () => {
    const { repoRoot, differences } = syncedRepo();
    write(repoRoot, "public/IntuneTemplates/Compliance/script.ps1", "exit 0");

    expect(differences()).toEqual([]);
  });

  it("ignores a UTF-8 BOM and line endings", () => {
    const { repoRoot, differences } = syncedRepo();
    const text = readFileSync(path.join(repoRoot, "public", CA_FILE), "utf8");
    write(repoRoot, `public/${CA_FILE}`, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text.replace(/\n/g, "\r\n"), "utf8")]));

    expect(differences()).toEqual([]);
  });

  it("reports a UTF-16 template file, which the browser cannot load", () => {
    const { repoRoot, differences } = syncedRepo();
    const text = readFileSync(path.join(repoRoot, "public", CA_FILE), "utf8");
    write(repoRoot, `public/${CA_FILE}`, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));

    expect(differences()).toEqual([`not UTF-8: ${CA_FILE}`]);
  });

  it("reports changed, missing, and added template files", () => {
    const { repoRoot, differences } = syncedRepo();
    write(repoRoot, `public/${CA_FILE}`, '{"displayName":"edited by hand"}');
    rmSync(path.join(repoRoot, "public/IntuneTemplates/Compliance/Windows.json"));
    write(repoRoot, "public/IntuneTemplates/Filters/Added-Filters.json", '{"filters":[]}');

    const found = differences();

    expect(found).toEqual([
      "missing: IntuneTemplates/Compliance/Windows.json",
      `changed: ${CA_FILE}`,
      "not in the module: IntuneTemplates/Filters/Added-Filters.json",
    ]);
    expect(divergenceMessage(SHA, found)).toContain(`WebApp templates diverge from jorgeasaurus/IntuneHydrationKit@${SHA}:`);
    expect(divergenceMessage(SHA, found)).toContain("Run `npm run sync:templates` (do not edit public/IntuneTemplates");
  });

  it("reports a module contract that does not match the module", () => {
    const { repoRoot, differences } = syncedRepo();
    write(repoRoot, "templates/generated/moduleContract.json", '{"moduleVersion":"0.0.0","importKeys":[],"graphScopes":[]}');

    expect(differences()).toEqual(["changed: templates/generated/moduleContract.json"]);
  });

  it("reports a Win32 upload policy change in the module", () => {
    const { manifest, repoRoot } = syncedRepo();
    const changedManifest = { ...manifest, win32Upload: { ...manifest.win32Upload, appAttempts: 4 } };

    expect(
      findTemplateDifferences({ manifest: changedManifest, repoRoot, overrides: [], excludedFiles: [] })
    ).toEqual(["changed: templates/generated/moduleContract.json"]);
  });

  it("reports a module contract that keeps a Win32 upload key that the module removed", () => {
    const { repoRoot, differences } = syncedRepo();
    const contractPath = path.join(repoRoot, "templates/generated/moduleContract.json");
    const contract = JSON.parse(readFileSync(contractPath, "utf8"));
    write(repoRoot, "templates/generated/moduleContract.json", JSON.stringify({ ...contract, win32Upload: { ...contract.win32Upload, contentAttempts: 3 } }));

    expect(differences()).toEqual(["changed: templates/generated/moduleContract.json"]);
  });

  it("reports a module contract that lacks contentNotCommittedMessage", () => {
    const { repoRoot, differences } = syncedRepo();
    const contractPath = path.join(repoRoot, "templates/generated/moduleContract.json");
    const contract = JSON.parse(readFileSync(contractPath, "utf8"));
    const { contentNotCommittedMessage: _removed, ...win32Upload } = contract.win32Upload;
    write(repoRoot, "templates/generated/moduleContract.json", JSON.stringify({ ...contract, win32Upload }));

    expect(differences()).toEqual(["changed: templates/generated/moduleContract.json"]);
  });

  it("accepts an override that differs from the module and rejects one that is equal to it", () => {
    const { repoRoot, differences } = syncedRepo();
    const overridesDir = tempDir();
    const overrides = [{ path: CA_FILE, override: "ConditionalAccess/Override.json", reason: "test" }];

    write(overridesDir, "ConditionalAccess/Override.json", '{"displayName":"override"}');
    write(repoRoot, `public/${CA_FILE}`, '{"displayName":"override"}');
    expect(differences({ overrides, overridesDir })).toEqual([]);

    write(overridesDir, "ConditionalAccess/Override.json", MODULE_FILES["ConditionalAccess/Block legacy authentication.json"]);
    expect(differences({ overrides, overridesDir })).toEqual([
      expect.stringContaining(`override equal to the module: ${CA_FILE} (remove it from OVERRIDES`),
    ]);
  });

  it("rejects an override for a file that the module no longer has", () => {
    const { differences } = syncedRepo();
    const overrides = [{ path: "IntuneTemplates/ConditionalAccess/Gone.json", override: "ConditionalAccess/Gone.json", reason: "test" }];

    expect(differences({ overrides, overridesDir: tempDir() })).toEqual([
      expect.stringContaining("override has no module file: IntuneTemplates/ConditionalAccess/Gone.json"),
    ]);
  });

  it("rejects an exclusion for a file that the module no longer has", () => {
    const { differences } = syncedRepo();
    const excludedFiles = [{ path: "IntuneTemplates/ConditionalAccess/Gone.json", reason: "test" }];

    expect(differences({ excludedFiles })).toEqual([
      expect.stringContaining("excluded file is not in the module: IntuneTemplates/ConditionalAccess/Gone.json"),
    ]);
  });

  it("rejects a module category that is not synced and not excluded", () => {
    const { differences } = syncedRepo();

    const excludedCategories = EXCLUDED_CATEGORIES.filter((category) => category.module !== "MobileApps");

    expect(differences({ excludedCategories })).toEqual([
      expect.stringContaining("module category MobileApps is not synced and not excluded (add it to SYNCED_CATEGORIES"),
    ]);
  });

  it("rejects files in the folder of an excluded category", () => {
    const { repoRoot, differences } = syncedRepo();
    write(repoRoot, "public/IntuneTemplates/MobileApps/Windows/App.json", "{}");

    expect(differences()).toEqual([
      expect.stringContaining("not offered by the web app: IntuneTemplates/MobileApps/Windows/App.json (delete it"),
    ]);
  });

  it("rejects an excluded category that the module no longer has", () => {
    const { differences } = syncedRepo();
    const excludedCategories = [...EXCLUDED_CATEGORIES, { module: "Gone", dest: "IntuneTemplates/Gone", reason: "test" }];

    expect(differences({ excludedCategories })).toEqual([
      expect.stringContaining("excluded category is not in the module: Gone (remove it from EXCLUDED_CATEGORIES"),
    ]);
  });
});
