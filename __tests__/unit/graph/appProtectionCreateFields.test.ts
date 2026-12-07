// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";

import { EXPORT_ONLY_FIELDS, getAllowedCreateFields } from "@/lib/graph/appProtection";
import { listFiles, PUBLIC_DIR, readJsonFile } from "@/scripts/lib/templateCatalog";

// The OpenIntuneBaseline app protection templates are Graph exports, so each property that is
// not export-only is a setting. The templates in IntuneTemplates/AppProtection are not checked:
// they also hold properties of the other platform, which the create path removes on purpose.
const TEMPLATE_DIRS = ["IntuneTemplates/OpenIntuneBaseline/BYOD"];

const templates = TEMPLATE_DIRS.flatMap((dir) =>
  listFiles(path.join(PUBLIC_DIR, dir))
    .filter((file: string) => file.endsWith(".json"))
    .map((file: string) => `${dir}/${file}`)
);

describe("app protection create fields", () => {
  it("finds the app protection templates", () => {
    expect(templates.length).toBeGreaterThanOrEqual(2);
  });

  it.each(templates)("sends every setting of %s", (templatePath) => {
    const template = readJsonFile(path.join(PUBLIC_DIR, templatePath)) as Record<string, unknown>;
    const platform = template["@odata.type"] === "#microsoft.graph.iosManagedAppProtection" ? "iOS" : "android";
    const allowed = getAllowedCreateFields(platform);

    const left = Object.keys(template).filter(
      (key) => !key.includes("@") && !key.startsWith("#") && !allowed.has(key) && !EXPORT_ONLY_FIELDS.has(key)
    );

    expect(
      left,
      `These template properties are not sent when the policy is created: ${left.join(", ")}. Add each one to the create fields in lib/graph/appProtection.ts, or to EXPORT_ONLY_FIELDS if Graph does not accept it on create.`
    ).toEqual([]);
  });
});
