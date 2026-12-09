/**
 * The app that a Win32 create posts must be an app that the delete lookup finds and owns. The
 * fake tenant returns every property, so each app here is cut to the properties that the app list
 * selects: a marker in a property that the list does not read fails this test.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  WIN32_APP_LIST_SELECT,
  WIN32_LOB_APP_TYPE,
  buildWin32LobAppPayload,
  matchWin32Apps,
  type Win32LobApp,
} from "@/lib/graph/win32Apps";
import { configureImportPrefix } from "@/lib/utils/hydrationMarker";
import { getCustomizedAutopilotBrandingTemplate } from "@/lib/win32/autopilotBrandingConfig";
import { getWinGetVersionTemplate } from "@/lib/win32/wingetVersionTemplate";
import {
  AUTOPILOT_BRANDING_WIN32_APP,
  SEVEN_ZIP_WIN32_APP,
  getWin32AppTemplates,
  type Win32AppTemplate,
} from "@/templates/win32Apps";

/** The template with the ID, with the names of the current import prefix. */
function templateWithId(id: string): Win32AppTemplate {
  const template = getWin32AppTemplates().find((candidate) => candidate.id === id);
  if (!template) throw new Error(`No Win32 app template with ID ${id}.`);
  return template;
}

/** The app as the list returns it: the selected properties, the id and the type annotation. */
function listed(template: Win32AppTemplate): Win32LobApp {
  const payload = buildWin32LobAppPayload(template, template.packageFileName, "detection script");
  const app: Record<string, unknown> = { "@odata.type": payload["@odata.type"], id: "created-1" };
  for (const key of WIN32_APP_LIST_SELECT) if (key in payload) app[key] = payload[key];
  return app as unknown as Win32LobApp;
}

describe.each([
  { label: "default prefix", prefix: undefined },
  { label: "strict [smokeweb] prefix", prefix: "[smokeweb] " },
])("Win32 create and delete round trip: $label", ({ prefix }) => {
  let reset: (() => void) | undefined;

  beforeEach(() => {
    reset = prefix ? configureImportPrefix({ prefix, strict: true }) : undefined;
  });

  afterEach(() => {
    reset?.();
  });

  it("every template: the app that create posts is a Win32 app that the delete matcher owns", () => {
    const templates = getWin32AppTemplates();
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      const app = listed(template);
      expect(app["@odata.type"], template.displayName).toBe(WIN32_LOB_APP_TYPE);
      expect(matchWin32Apps([app], template.displayName).owned, template.displayName).toEqual([app]);
    }
  });

  it("a pinned WinGet version and a customized Autopilot Branding app stay owned under the task template name", () => {
    const sevenZip = templateWithId(SEVEN_ZIP_WIN32_APP.id);
    const branding = templateWithId(AUTOPILOT_BRANDING_WIN32_APP.id);
    const pinned = getWinGetVersionTemplate(sevenZip, "24.09");
    const customized = {
      ...getCustomizedAutopilotBrandingTemplate({ removedApps: ["Clipchamp.Clipchamp"], enabledTasks: ["Hide-ABWidgets"] }),
      displayName: branding.displayName,
    };

    expect(pinned.notes).toContain("WinGetPackageVersion: 24.09");
    expect(customized.notes).toContain("customized");
    expect(matchWin32Apps([listed(pinned)], sevenZip.displayName).owned).toHaveLength(1);
    expect(matchWin32Apps([listed(customized)], branding.displayName).owned).toHaveLength(1);
  });

  it("without the notes the app is a name match but not owned", () => {
    const template = getWin32AppTemplates()[0];
    const app = { ...listed(template), notes: undefined };

    const matches = matchWin32Apps([app], template.displayName);

    expect(matches.nameMatches).toEqual([app]);
    expect(matches.owned).toEqual([]);
  });
});

describe("Win32 name match in strict prefix mode", () => {
  it("strict mode: the [IHD] name of the same app is not a name match", () => {
    const defaultApp = listed(templateWithId(SEVEN_ZIP_WIN32_APP.id));
    const reset = configureImportPrefix({ prefix: "[smokeweb] ", strict: true });
    try {
      const strictTemplate = templateWithId(SEVEN_ZIP_WIN32_APP.id);

      const matches = matchWin32Apps([defaultApp], strictTemplate.displayName);

      expect(defaultApp.displayName).toBe("7-Zip - [IHD]");
      expect(matches).toEqual({ nameMatches: [], owned: [] });
    } finally {
      reset();
    }
  });
});
