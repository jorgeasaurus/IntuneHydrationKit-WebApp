// @vitest-environment node
/**
 * A property that the module adds to a template does nothing in the web app until code reads it.
 * `requiresServicePrincipalOwner` was in Static-Groups.json and no code read it, so the Autopilot
 * device preparation group had no owner. These tests fail when a template has such a property.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { collectKeys, findUnreadKeys, listFiles, readJson } from "../../helpers/templateKeyCoverage";

const ROOT = process.cwd();
const TEMPLATE_ROOTS = ["public/IntuneTemplates", "public/CISIntuneBaselines"];
const LIB_SOURCES = listFiles(path.join(ROOT, "lib"), [".ts", ".tsx"]).map((fileName) => ({
  fileName,
  text: readFileSync(fileName, "utf8"),
}));
const FIX = "Read the property in lib/, or add it to the allow-list in this file with a reason.";

/**
 * Group and filter templates are written for the kit: the code builds the Graph body from named
 * properties, so a property that no code reads is lost. Each folder lists the properties that
 * the code does not read on purpose, with a reason.
 */
const GROUP_PLATFORM_REASON = "Label of the group. A group has no platform in Graph, and the module does not send it.";
const UNREAD_KEYS_BY_FOLDER: Record<string, Record<string, string>> = {
  StaticGroups: { platform: GROUP_PLATFORM_REASON },
  DynamicGroups: {
    platform: GROUP_PLATFORM_REASON,
    membershipType: "Label of the dynamic group (DynamicDevice or DynamicUser). The membership rule decides the type, and the module does not read it.",
  },
  Filters: {},
};

/**
 * Policy templates are Graph bodies that the code sends as they are, so their properties need no
 * reader. A name that starts with "require" or "requires" can also be a kit instruction, so each
 * such name must be read in lib/ or be listed here as a Graph property.
 */
const GRAPH_REQUIRE_PROPERTIES: Record<string, string> = {
  requireClass3Biometrics: "androidManagedAppProtection property.",
  requirePinAfterBiometricChange: "androidManagedAppProtection property.",
  requireHealthyDeviceReport: "windows10CompliancePolicy property.",
  requireNoPendingSystemUpdates: "Android Enterprise compliance policy property.",
  requireCompanyPortalOnSetupAssistantEnrolledDevices: "depIOSEnrollmentProfile and depMacOSEnrollmentProfile property.",
  requiresUserAuthentication: "depIOSEnrollmentProfile and depMacOSEnrollmentProfile property.",
};

function keysOf(files: string[]): Set<string> {
  const keys = new Set<string>();
  for (const file of files) collectKeys(readJson(file), keys);
  return keys;
}

const folderKeys = (folder: string) => keysOf(listFiles(path.join(ROOT, "public/IntuneTemplates", folder), [".json"]));
const requireKeys = [...keysOf(TEMPLATE_ROOTS.flatMap((root) => listFiles(path.join(ROOT, root), [".json"])))].filter((key) =>
  /^requires?[A-Z_]/.test(key)
);

describe("template properties that the code must read", () => {
  it.each(Object.keys(UNREAD_KEYS_BY_FOLDER))("reads every property of the %s templates", (folder) => {
    const keys = folderKeys(folder);
    expect(keys).toContain("displayName");

    const unread = findUnreadKeys(keys, LIB_SOURCES, UNREAD_KEYS_BY_FOLDER[folder]);

    expect(unread, `No code in lib/ reads these ${folder} properties: ${unread.join(", ")}. ${FIX}`).toEqual([]);
  });

  it("finds the owner flag in the static group templates, so the check above covers it", () => {
    expect(folderKeys("StaticGroups")).toContain("requiresServicePrincipalOwner");
    expect(UNREAD_KEYS_BY_FOLDER.StaticGroups).not.toHaveProperty("requiresServicePrincipalOwner");
  });

  it("reads every require* property of every template, or lists it as a Graph property", () => {
    expect(requireKeys).toContain("requiresServicePrincipalOwner");

    const unread = findUnreadKeys(requireKeys, LIB_SOURCES, GRAPH_REQUIRE_PROPERTIES);

    expect(unread, `No code in lib/ reads: ${unread.join(", ")}. ${FIX}`).toEqual([]);
  });

  it("keeps the allow-lists free of entries that are not needed", () => {
    const staleFolderKeys = Object.entries(UNREAD_KEYS_BY_FOLDER).flatMap(([folder, allowed]) =>
      Object.keys(allowed).filter((key) => !folderKeys(folder).has(key)).map((key) => `${folder}: ${key}`)
    );
    const staleRequireKeys = Object.keys(GRAPH_REQUIRE_PROPERTIES).filter((key) => !requireKeys.includes(key));

    expect([...staleFolderKeys, ...staleRequireKeys], "Remove these allow-list entries").toEqual([]);
    const reasons = [...Object.values(UNREAD_KEYS_BY_FOLDER).flatMap((allowed) => Object.values(allowed)), ...Object.values(GRAPH_REQUIRE_PROPERTIES)];
    for (const reason of reasons) expect(reason.length).toBeGreaterThan(10);
  });
});

describe("the checker", () => {
  it("passes for the code as it is and reports the flag when the code does not read it", () => {
    expect(findUnreadKeys(["requiresServicePrincipalOwner"], LIB_SOURCES)).toEqual([]);

    // The same code with each read of the flag put in a comment. The type declaration stays.
    const withoutRead = LIB_SOURCES.map(({ fileName, text }) => ({
      fileName,
      text: text.replace(/\.requiresServicePrincipalOwner\b|"requiresServicePrincipalOwner" in\b/g, "/* $& */"),
    }));
    expect(withoutRead.some(({ text }) => text.includes("requiresServicePrincipalOwner?: boolean"))).toBe(true);
    expect(withoutRead.some(({ text }) => text.includes("/* .requiresServicePrincipalOwner */"))).toBe(true);
    expect(withoutRead.some(({ text }) => text.includes('/* "requiresServicePrincipalOwner" in */'))).toBe(true);
    expect(findUnreadKeys(["requiresServicePrincipalOwner"], withoutRead)).toEqual(["requiresServicePrincipalOwner"]);
  });

  it("counts a property access as a read, and not a type declaration, a string or a longer name", () => {
    const keys = ["flag", "other", "typed", "quoted", "prefix"];
    const source = `
      interface Template { typed?: boolean }
      const name = "quoted";
      if (template.flag || template?.other) run(template.prefixLonger);
    `;

    expect(findUnreadKeys(keys, source)).toEqual(["prefix", "quoted", "typed"]);
    expect(findUnreadKeys(keys, source, { typed: "reason", quoted: "reason" })).toEqual(["prefix"]);
  });

  it.each([
    ["a line comment", "// if (template.flag) run();\nrun(template.other);"],
    ["a block comment", "/* template.flag and template[\"flag\"] */ run(template.other);"],
    ["a string", "const text = \"template.flag\"; run(template.other, text);"],
    ["the text of a template literal", "run(template.other, `template.flag ${template.other} template.flag`);"],
  ])("does not count a mention in %s as a read", (_name, source) => {
    expect(findUnreadKeys(["flag", "other"], source)).toEqual(["flag"]);
  });

  it.each([
    ["a property access", "run(template.flag);"],
    ["an optional property access", "run(template?.flag);"],
    ["an element access with a string literal", "run(template[\"flag\"], template[`flag`]);"],
    ["a destructuring", "const { flag } = template;"],
    ["a destructuring with a new name", "function f({ flag: renamed }: Template) { return renamed; }"],
    ["an in check", "if (\"flag\" in template) run();"],
  ])("counts %s as a read", (_name, source) => {
    expect(findUnreadKeys(["flag"], source)).toEqual([]);
  });

  it("collects the property names at every depth", () => {
    expect([...collectKeys({ groups: [{ displayName: "a", nested: { requiresX: true } }], top: 1 })].sort()).toEqual([
      "displayName",
      "groups",
      "nested",
      "requiresX",
      "top",
    ]);
  });
});
