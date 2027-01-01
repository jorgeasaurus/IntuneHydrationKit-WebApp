// @vitest-environment node
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createModule, MODULE_FILES, SHA, tempDir, WIN32_UPLOAD, write } from "@/__tests__/helpers/moduleFixture";

import { findStaleFiles, staleMessage } from "@/scripts/generate-template-catalog";
import { hashTemplateFile, SYNCED_CATEGORIES } from "@/scripts/lib/templateCatalog";
import { syncFromModule } from "@/scripts/sync-templates";

describe("generated template files", () => {
  it("match the template files in public/", () => {
    expect(findStaleFiles(), staleMessage(findStaleFiles())).toEqual([]);
  });
});

describe("hashTemplateFile", () => {
  it("gives the same hash for UTF-8, UTF-8 BOM, and UTF-16 LE with CRLF", () => {
    const dir = tempDir();
    write(dir, "utf8.json", '{\n  "a": "é"\n}\n');
    write(dir, "bom.json", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{\r\n  "a": "é"\r\n}\r\n', "utf8")]));
    write(dir, "utf16.json", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{\r\n  "a": "é"\r\n}\r\n', "utf16le")]));

    const hashes = ["utf8.json", "bom.json", "utf16.json"].map((file) => hashTemplateFile(path.join(dir, file)));
    expect(new Set(hashes).size).toBe(1);
  });
});

describe("syncFromModule", () => {
  it("replaces the generated folders with the module templates and records the pin", () => {
    const repoRoot = tempDir();
    write(repoRoot, "public/IntuneTemplates/ConditionalAccess/Stale policy.json", "{}");

    const changes = syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [] });

    expect(changes.removed).toEqual(["IntuneTemplates/ConditionalAccess/Stale policy.json"]);
    expect(changes.added).toContain("IntuneTemplates/ConditionalAccess/Block legacy authentication.json");
    expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/ConditionalAccess/Stale policy.json"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/MobileApps/Windows/App.json"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "public/CISIntuneBaselines/1.0 - Android Benchmarks/Android Compliance/ReadMe.txt"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/OpenIntuneBaseline/WINDOWS/PolicyManifest.json"))).toBe(false);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${SHA}\n`);

    const oibManifest = JSON.parse(readFileSync(path.join(repoRoot, "public/IntuneTemplates/OpenIntuneBaseline/manifest.json"), "utf8"));
    expect(oibManifest).toMatchObject({ sourceSha: SHA, windowsVersion: "4.0.1", totalFiles: 2 });

    const catalog = JSON.parse(readFileSync(path.join(repoRoot, "templates/generated/templateCatalog.json"), "utf8"));
    expect(catalog.conditionalAccess).toEqual(["ConditionalAccess/Block legacy authentication.json"]);
    expect(catalog.dynamicGroups).toEqual([{ path: "DynamicGroups/OS-Groups.json", count: 2 }]);
    expect(catalog.cisBaseline).toMatchObject({ totalFiles: 1, categories: [{ id: "cis-android", count: 1 }] });
    // A remediation folder bundles its scripts: they are copied, and the catalog lists only the policy JSON.
    for (const script of ["detect.ps1", "remediate.ps1"]) {
      expect(readFileSync(path.join(repoRoot, `public/IntuneTemplates/Remediations/Windows-Time-Sync/${script}`), "utf8")).toBe("exit 0");
    }
    expect(catalog.remediations).toEqual(["Remediations/Windows-Time-Sync/Windows-Time-Sync.json"]);
    expect(catalog.windowsUpdates).toEqual(["WindowsUpdates/Windows-Feature-Update-25H2.json"]);
    expect(catalog.cloudPki).toEqual(["Certificates/CloudPKI/Cloud-PKI-Root-CA.json"]);

    expect(JSON.parse(readFileSync(path.join(repoRoot, "templates/generated/moduleContract.json"), "utf8"))).toEqual({
      moduleVersion: "9.9.9",
      importKeys: ["cisBaselines"],
      graphScopes: ["Group.ReadWrite.All"],
      win32Upload: WIN32_UPLOAD,
    });
    expect(findStaleFiles(repoRoot)).toEqual([]);
  });

  it("reports generated files as stale when a template file is added by hand", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [] });

    write(repoRoot, "public/IntuneTemplates/ConditionalAccess/Added by hand.json", '{"displayName":"x"}');

    expect(findStaleFiles(repoRoot)).toEqual(["templates/generated/templateCatalog.json"]);
    expect(staleMessage(findStaleFiles(repoRoot))).toContain("Run `npm run generate:templates`");
  });

  it("stops when a module file does not match the module manifest", () => {
    const moduleDir = createModule();
    write(moduleDir, "Templates/Compliance/Windows.json", '{"displayName":"changed after the manifest"}');

    expect(() => syncFromModule({ moduleDir, sha: SHA, repoRoot: tempDir(), overrides: [] })).toThrow(/does not match Templates\/catalog\.manifest\.json/);
  });

  it("leaves public/ unchanged when the module tree does not match its manifest", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [] });
    const kept = path.join(repoRoot, "public/IntuneTemplates/AppProtection/Android.json");

    const changed = createModule();
    write(changed, "Templates/StaticGroups/Static-Groups.json", '{"groups":[]}');
    expect(() => syncFromModule({ moduleDir: changed, sha: "b".repeat(40), repoRoot, overrides: [] })).toThrow(/does not match/);

    const missing = createModule();
    rmSync(path.join(missing, "Templates/Compliance/Windows.json"));
    expect(() => syncFromModule({ moduleDir: missing, sha: "b".repeat(40), repoRoot, overrides: [] })).toThrow(/is in Templates\/catalog\.manifest\.json but not in the module/);

    const unlisted = createModule();
    write(unlisted, "Templates/Compliance/Unlisted.json", "{}");
    expect(() => syncFromModule({ moduleDir: unlisted, sha: "b".repeat(40), repoRoot, overrides: [] })).toThrow(/is not in Templates\/catalog\.manifest\.json/);

    expect(existsSync(kept)).toBe(true);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${SHA}\n`);
    expect(findStaleFiles(repoRoot)).toEqual([]);
  });

  it("writes a UTF-16 module template as UTF-8 with the same text and hash", () => {
    const text = '{\r\n  "displayName": "Café"\r\n}\r\n';
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    const moduleDir = createModule({ ...MODULE_FILES, "Compliance/Windows.json": utf16 });
    const repoRoot = tempDir();

    syncFromModule({ moduleDir, sha: SHA, repoRoot, overrides: [] });

    const written = path.join(repoRoot, "public/IntuneTemplates/Compliance/Windows.json");
    expect(readFileSync(written).equals(Buffer.from(text, "utf8"))).toBe(true);
    expect(hashTemplateFile(written)).toBe(hashTemplateFile(path.join(moduleDir, "Templates/Compliance/Windows.json")));
  });

  it.each(["../../../package.json", "/tmp/escape.json", "sub/../../escape.json", "C:\\escape.json"])(
    "stops before it changes public/ when the module manifest lists the path %s",
    (unsafePath) => {
      const repoRoot = tempDir();
      syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [] });
      write(repoRoot, "package.json", "kept");

      const moduleDir = createModule();
      const manifestPath = path.join(moduleDir, "Templates/catalog.manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.categories.Compliance.files[unsafePath] = "0".repeat(64);
      write(moduleDir, "Templates/catalog.manifest.json", JSON.stringify(manifest));
      write(moduleDir, "Templates/package.json", '{"displayName":"escaped"}');

      expect(() => syncFromModule({ moduleDir, sha: "b".repeat(40), repoRoot, overrides: [] })).toThrow(
        /is not a path below its category folder/
      );

      expect(readFileSync(path.join(repoRoot, "package.json"), "utf8")).toBe("kept");
      expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/Compliance/Windows.json"))).toBe(true);
      expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${SHA}\n`);
    }
  );

  it("stops when the pinned module commit has no manifest", () => {
    const moduleDir = createModule();
    rmSync(path.join(moduleDir, "Templates/catalog.manifest.json"));

    expect(() => syncFromModule({ moduleDir, sha: SHA, repoRoot: tempDir(), overrides: [] })).toThrow(/npm run sync:templates -- --ref main/);
  });

  it("keeps an override in place of the module file and stops when the module file is gone", () => {
    const overridesDir = tempDir();
    write(overridesDir, "ConditionalAccess/Block legacy authentication.json", '{"displayName":"override"}');
    const overrides = [
      {
        path: "IntuneTemplates/ConditionalAccess/Block legacy authentication.json",
        override: "ConditionalAccess/Block legacy authentication.json",
        reason: "test",
      },
    ];
    const repoRoot = tempDir();

    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides, overridesDir });

    expect(
      readFileSync(path.join(repoRoot, "public/IntuneTemplates/ConditionalAccess/Block legacy authentication.json"), "utf8")
    ).toBe('{"displayName":"override"}');

    const { "ConditionalAccess/Block legacy authentication.json": _removed, ...rest } = MODULE_FILES;
    const withoutFile = { ...rest, "ConditionalAccess/Other.json": '{"displayName":"Other"}' };
    expect(() =>
      syncFromModule({ moduleDir: createModule(withoutFile), sha: SHA, repoRoot: tempDir(), overrides, overridesDir })
    ).toThrow(/Remove it from OVERRIDES/);
  });

  it("does not copy a module file that is in the exclusion list", () => {
    const repoRoot = tempDir();
    const files = {
      ...MODULE_FILES,
      "ConditionalAccess/Secure account recovery with identity verification (Preview).json": '{"displayName":"x"}',
    };

    syncFromModule({ moduleDir: createModule(files), sha: SHA, repoRoot, overrides: [] });

    expect(
      existsSync(
        path.join(repoRoot, "public/IntuneTemplates/ConditionalAccess/Secure account recovery with identity verification (Preview).json")
      )
    ).toBe(false);
  });

  it("maps every synced module category to a different folder", () => {
    expect(new Set(SYNCED_CATEGORIES.map((category) => category.dest)).size).toBe(SYNCED_CATEGORIES.length);
  });

  it("skips metadata-only updates (new SHA and moduleVersion) when skipMetadataOnly is true", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [], excludedFiles: [] });

    const nextSha = "b".repeat(40);
    const nextModule = createModule();
    const manifestPath = path.join(nextModule, "Templates/catalog.manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.moduleVersion = "9.9.10";
    write(nextModule, "Templates/catalog.manifest.json", JSON.stringify(manifest));

    const result = syncFromModule({
      moduleDir: nextModule,
      sha: nextSha,
      repoRoot,
      overrides: [],
      excludedFiles: [],
      skipMetadataOnly: true,
    });

    expect(result).toEqual({ added: [], removed: [], changed: [], skipped: true });
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${SHA}\n`);
    expect(JSON.parse(readFileSync(path.join(repoRoot, "templates/generated/moduleContract.json"), "utf8")).moduleVersion).toBe("9.9.9");
  });

  it("still syncs with skipMetadataOnly when functional contract fields change", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [], excludedFiles: [] });

    const nextSha = "c".repeat(40);
    const nextModule = createModule();
    const manifestPath = path.join(nextModule, "Templates/catalog.manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.graphScopes = ["Group.ReadWrite.All", "Policy.ReadWrite.ConditionalAccess"];
    write(nextModule, "Templates/catalog.manifest.json", JSON.stringify(manifest));

    const result = syncFromModule({
      moduleDir: nextModule,
      sha: nextSha,
      repoRoot,
      overrides: [],
      excludedFiles: [],
      skipMetadataOnly: true,
    });

    expect(result.skipped).toBe(false);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${nextSha}\n`);
    expect(JSON.parse(readFileSync(path.join(repoRoot, "templates/generated/moduleContract.json"), "utf8")).graphScopes).toEqual(
      manifest.graphScopes
    );
  });

  it("still syncs with skipMetadataOnly when a template file changes", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [], excludedFiles: [] });

    const nextSha = "d".repeat(40);
    const nextModule = createModule({ ...MODULE_FILES, "Compliance/Windows.json": '{"displayName":"Updated Compliance"}' });

    const result = syncFromModule({
      moduleDir: nextModule,
      sha: nextSha,
      repoRoot,
      overrides: [],
      excludedFiles: [],
      skipMetadataOnly: true,
    });

    expect(result.skipped).toBe(false);
    expect(result.changed).toEqual(["IntuneTemplates/Compliance/Windows.json"]);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${nextSha}\n`);
  });

  it("does not skip when manifest drift exists (new module category or missing excluded file)", () => {
    const repoRoot = tempDir();
    syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [], excludedFiles: [] });

    const nextSha = "e".repeat(40);
    const withNewCategory = createModule({ ...MODULE_FILES, "NewCategory/Policy.json": '{"displayName":"New"}' });
    const categoryResult = syncFromModule({
      moduleDir: withNewCategory,
      sha: nextSha,
      repoRoot,
      overrides: [],
      excludedFiles: [],
      skipMetadataOnly: true,
    });
    expect(categoryResult.skipped).toBe(false);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${nextSha}\n`);

    const missingExcludedSha = "f".repeat(40);
    const excludedResult = syncFromModule({
      moduleDir: createModule(),
      sha: missingExcludedSha,
      repoRoot,
      overrides: [],
      excludedFiles: [{ path: "IntuneTemplates/ConditionalAccess/Removed.json", reason: "test" }],
      skipMetadataOnly: true,
    });
    expect(excludedResult.skipped).toBe(false);
    expect(readFileSync(path.join(repoRoot, "public/IntuneTemplates/.module-ref"), "utf8")).toBe(`${missingExcludedSha}\n`);
  });
});
