import { afterEach, describe, expect, it } from "vitest";

import { cacheTemplates, clearCategoryCache, getCachedTemplates } from "@/lib/templates/loader";
import {
  IMPORT_PREFIX,
  addImportPrefix,
  configureImportPrefix,
  getImportPrefix,
  hasConditionalAccessHydrationMarker,
  hasNotificationTemplateMarker,
  isRunVisibleName,
  isStrictPrefix,
  normalizeConditionalAccessPolicyName,
} from "@/lib/utils/hydrationMarker";

describe("import prefix run configuration", () => {
  let reset: (() => void) | undefined;

  afterEach(() => {
    reset?.();
    reset = undefined;
  });

  it("uses the [IHD] prefix without strict matching by default", () => {
    expect(getImportPrefix()).toBe("[IHD] ");
    expect(getImportPrefix()).toBe(IMPORT_PREFIX);
    expect(isStrictPrefix()).toBe(false);
    expect(isRunVisibleName("Hand-made policy")).toBe(true);
    expect(isRunVisibleName(undefined)).toBe(true);
  });

  it("sets the prefix and strict matching, and the returned function restores the previous values", () => {
    reset = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });

    expect(getImportPrefix()).toBe("[smoke-web] ");
    expect(isStrictPrefix()).toBe(true);
    expect(addImportPrefix("Windows Devices")).toBe("[smoke-web] Windows Devices");
    expect(addImportPrefix("[smoke-web] Windows Devices")).toBe("[smoke-web] Windows Devices");

    reset();
    reset = undefined;
    expect(getImportPrefix()).toBe(IMPORT_PREFIX);
    expect(isStrictPrefix()).toBe(false);
    expect(addImportPrefix("Windows Devices")).toBe("[IHD] Windows Devices");
  });

  it.each(["[smoke-web]", "smoke-web ", "[smoke web] ", "[-smoke] ", "[] ", "[a-very-long-tag-name-x] ", "[smoke-web]  "])(
    "rejects the prefix %j",
    (prefix) => {
      expect(() => configureImportPrefix({ prefix, strict: true })).toThrow(/not valid/);
      expect(getImportPrefix()).toBe(IMPORT_PREFIX);
    }
  );

  it("rejects a custom prefix without strict matching", () => {
    expect(() => configureImportPrefix({ prefix: "[smoke-web] ", strict: false })).toThrow(/needs strict matching/);
    expect(getImportPrefix()).toBe(IMPORT_PREFIX);
  });

  it("in strict mode shows only names that start with the run prefix", () => {
    reset = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });

    expect(isRunVisibleName("[smoke-web] Windows Devices")).toBe(true);
    for (const name of ["Windows Devices", "[IHD] Windows Devices", "[SMOKE-WEB] Windows Devices", " [smoke-web] Windows Devices", undefined, null]) {
      expect(isRunVisibleName(name), String(name)).toBe(false);
    }
  });

  it("allows strict matching with the default prefix", () => {
    reset = configureImportPrefix({ prefix: IMPORT_PREFIX, strict: true });

    expect(isRunVisibleName("[IHD] Windows Devices")).toBe(true);
    expect(isRunVisibleName("Windows Devices")).toBe(false);
  });

  it("in strict mode marks a Conditional Access policy only by the run prefix", () => {
    expect(hasConditionalAccessHydrationMarker("Require MFA [Imported by Intune Hydration Kit]")).toBe(true);
    expect(hasConditionalAccessHydrationMarker("[IHD] Require MFA")).toBe(true);

    reset = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });

    expect(hasConditionalAccessHydrationMarker("[smoke-web] Require MFA")).toBe(true);
    expect(hasConditionalAccessHydrationMarker("[IHD] Require MFA")).toBe(false);
    expect(hasConditionalAccessHydrationMarker("Require MFA [Imported by Intune Hydration Kit]")).toBe(false);
    expect(hasConditionalAccessHydrationMarker("Require MFA [Intune Hydration Kit]")).toBe(false);
    expect(normalizeConditionalAccessPolicyName("[smoke-web] Require MFA")).toBe("require mfa");
  });

  it("in strict mode marks a notification template only by the run prefix and a kit name", () => {
    reset = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });
    const kitNames = ["[smoke-web] First Alert"];

    expect(hasNotificationTemplateMarker("[smoke-web] First Alert", kitNames)).toBe(true);
    expect(hasNotificationTemplateMarker("[IHD] First Alert", kitNames)).toBe(false);
    expect(hasNotificationTemplateMarker("First Alert", kitNames)).toBe(false);
  });
});

describe("template cache and the run prefix", () => {
  afterEach(() => {
    clearCategoryCache("prefix-test");
  });

  it("does not give templates that were loaded with another prefix or strictness", () => {
    cacheTemplates("prefix-test", [{ displayName: "[IHD] Windows Devices" }]);
    const resetStrict = configureImportPrefix({ prefix: IMPORT_PREFIX, strict: true });
    expect(getCachedTemplates("prefix-test")).toBeNull();

    cacheTemplates("prefix-test", [{ displayName: "[IHD] Windows Devices", name: "[IHD] Linux" }]);
    const resetSmoke = configureImportPrefix({ prefix: "[smoke-web] ", strict: true });
    expect(getCachedTemplates("prefix-test")).toBeNull();

    resetSmoke();
    resetStrict();
    expect(getCachedTemplates("prefix-test")).toBeNull();
  });
});
