// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { findStaleFiles, staleMessage } from "@/scripts/generate-template-catalog";
import { hashTemplateFile, SYNCED_CATEGORIES } from "@/scripts/lib/templateCatalog";
import { syncFromModule } from "@/scripts/sync-templates";

const SHA = "a".repeat(40);
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "template-sync-test-"));
  tempDirs.push(dir);
  return dir;
}

function write(root: string, relativePath: string, content: string | Buffer): void {
  const filePath = path.join(root, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

const MODULE_FILES: Record<string, string> = {
  "AppProtection/Android.json": '{"@odata.type":"#microsoft.graph.androidManagedAppProtection","displayName":"Android"}',
  "Compliance/Windows.json": '{"@odata.type":"#microsoft.graph.windows10CompliancePolicy","displayName":"Windows"}',
  "ConditionalAccess/Block legacy authentication.json": '{"displayName":"Block legacy authentication"}',
  "DynamicGroups/OS-Groups.json": '{"groups":[{"displayName":"A","description":"a"},{"displayName":"B","description":"b"}]}',
  "Enrollment/Windows-ESP-Profile.json": '{"displayName":"ESP"}',
  "Filters/Android-Filters.json": '{"filters":[{"displayName":"F","description":"f","platform":"android","rule":"r"}]}',
  "Notifications/First-Warning.json": '{"displayName":"First Warning"}',
  "StaticGroups/Static-Groups.json": '{"groups":[{"displayName":"S","description":"s"}]}',
  "OpenIntuneBaseline/WINDOWS/PolicyManifest.json": '{"oibVersion":"v4.0.1"}',
  "OpenIntuneBaseline/WINDOWS/IntuneManagement/SettingsCatalog/Win - Policy.json": '{"name":"Win - Policy"}',
  "OpenIntuneBaseline/BYOD/IntuneManagement/AppProtection/Android - BYOD.json": '{"displayName":"Android - BYOD"}',
  "CISBaselines/1.0 - Android Benchmarks/Android Compliance/Policy.json": '{"displayName":"Policy"}',
  "CISBaselines/1.0 - Android Benchmarks/Android Compliance/ReadMe.txt": "not a template",
  "MobileApps/Windows/App.json": '{"displayName":"App"}',
};

function createModule(files: Record<string, string> = MODULE_FILES): string {
  const moduleDir = tempDir();
  const categories: Record<string, { count: number; files: Record<string, string> }> = {};

  for (const [relativePath, content] of Object.entries(files)) {
    write(moduleDir, `Templates/${relativePath}`, content);
    const [category, ...rest] = relativePath.split("/");
    categories[category] ??= { count: 0, files: {} };
    categories[category].count += 1;
    categories[category].files[rest.join("/")] = hashTemplateFile(path.join(moduleDir, "Templates", relativePath));
  }

  write(
    moduleDir,
    "Templates/catalog.manifest.json",
    JSON.stringify({ moduleVersion: "9.9.9", importKeys: ["cisBaselines"], graphScopes: ["Group.ReadWrite.All"], categories })
  );
  return moduleDir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
    write(repoRoot, "public/IntuneTemplates/MobileApps/Windows/Kept.json", "{}");

    const changes = syncFromModule({ moduleDir: createModule(), sha: SHA, repoRoot, overrides: [] });

    expect(changes.removed).toEqual(["IntuneTemplates/ConditionalAccess/Stale policy.json"]);
    expect(changes.added).toContain("IntuneTemplates/ConditionalAccess/Block legacy authentication.json");
    expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/ConditionalAccess/Stale policy.json"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "public/IntuneTemplates/MobileApps/Windows/Kept.json"))).toBe(true);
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

    expect(JSON.parse(readFileSync(path.join(repoRoot, "templates/generated/moduleContract.json"), "utf8"))).toEqual({
      moduleVersion: "9.9.9",
      importKeys: ["cisBaselines"],
      graphScopes: ["Group.ReadWrite.All"],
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
});
