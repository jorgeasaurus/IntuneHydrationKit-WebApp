import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCISGroupPolicyConfigurationPayload } from "@/lib/hydration/policyCreators";
import { detectCISPolicyType } from "@/lib/hydration/policyDetection";
import { PUBLIC_DIR, readJsonFile } from "@/scripts/lib/templateCatalog";

const CIS_DIR = path.join(PUBLIC_DIR, "CISIntuneBaselines");

interface ODataBindEntry {
  path: string;
  value: unknown;
}

function collectODataBinds(value: unknown, segments: string[] = []): ODataBindEntry[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectODataBinds(item, segments));
  }
  if (!value || typeof value !== "object") {
    return [];
  }

  const binds: ODataBindEntry[] = [];
  for (const [key, nested] of Object.entries(value)) {
    const nextPath = [...segments, key];
    if (key.endsWith("@odata.bind")) {
      binds.push({ path: nextPath.join("."), value: nested });
    } else {
      binds.push(...collectODataBinds(nested, nextPath));
    }
  }
  return binds;
}

describe("CIS Group Policy OData bind preservation", () => {
  it("preserves every *@odata.bind in every bundled CIS GroupPolicyConfiguration payload", () => {
    const manifest = readJsonFile(path.join(CIS_DIR, "manifest.json")) as { files: Array<{ path: string }> };
    expect(manifest.files.length).toBeGreaterThan(0);

    let templatesWithBinds = 0;
    let totalBinds = 0;

    for (const file of manifest.files) {
      const template = readJsonFile(path.join(CIS_DIR, file.path)) as Record<string, unknown>;
      if (detectCISPolicyType(template) !== "GroupPolicyConfiguration") {
        continue;
      }

      const templateBinds = collectODataBinds(template);
      const payload = buildCISGroupPolicyConfigurationPayload(template);
      const payloadBinds = collectODataBinds(payload);

      expect(payloadBinds, file.path).toEqual(templateBinds);

      if (templateBinds.length > 0) {
        templatesWithBinds += 1;
        totalBinds += templateBinds.length;
      }
    }

    expect(templatesWithBinds).toBe(8);
    expect(totalBinds).toBe(19);
  });

  it("has no *@odata.bind in any non-GroupPolicyConfiguration CIS manifest template", () => {
    const manifest = readJsonFile(path.join(CIS_DIR, "manifest.json")) as { files: Array<{ path: string }> };
    expect(manifest.files.length).toBeGreaterThan(0);

    let nonGroupPolicyCount = 0;
    const unexpectedBinds: Array<{ path: string; type: string; binds: ODataBindEntry[] }> = [];

    for (const file of manifest.files) {
      const template = readJsonFile(path.join(CIS_DIR, file.path)) as Record<string, unknown>;
      const type = detectCISPolicyType(template);
      if (type === "GroupPolicyConfiguration") {
        continue;
      }

      nonGroupPolicyCount += 1;
      const binds = collectODataBinds(template);
      if (binds.length > 0) {
        unexpectedBinds.push({ path: file.path, type, binds });
      }
    }

    expect(nonGroupPolicyCount).toBeGreaterThan(0);
    expect(unexpectedBinds).toEqual([]);
  });
});
