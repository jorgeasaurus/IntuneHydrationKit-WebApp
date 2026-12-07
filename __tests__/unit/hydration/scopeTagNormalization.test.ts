import { describe, expect, it, vi } from "vitest";

import { cleanPolicyRecursively, cleanSettingsCatalogPolicy } from "@/lib/hydration/cleaners";
import {
  buildCISGroupPolicyConfigurationPayload,
  buildCISSecurityIntentPayload,
  createBaselineCompliancePolicy,
  createCISCompliancePolicy,
  createCISDeviceConfiguration,
  createDeviceConfigurationPolicy,
  createDriverUpdateProfile,
  createSettingsCatalogPolicy,
  createV2CompliancePolicy,
} from "@/lib/hydration/policyCreators";
import { createAppProtectionPolicy } from "@/lib/graph/appProtection";
import type { GraphClient } from "@/lib/graph/client";
import type { AppProtectionPolicy } from "@/types/graph";

// A scope tag ID from the tenant where the template was exported (the 80 CIS Edge L1 templates had "2").
const SOURCE_TENANT_TAGS = ["2", "7"];

function template(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    "@odata.type": "#microsoft.graph.windows10CompliancePolicy",
    name: "[IHD] Policy",
    displayName: "[IHD] Policy",
    description: "",
    platforms: "windows10",
    technologies: "mdm",
    roleScopeTagIds: [...SOURCE_TENANT_TAGS],
    settings: [],
    ...extra,
  };
}

function scopeTagsIn(value: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) value.forEach((item) => scopeTagsIn(item, found));
  else if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (key === "roleScopeTagIds") found.push(nested);
      else scopeTagsIn(nested, found);
    }
  }
  return found;
}

describe("scope tag normalization", () => {
  it("replaces template scope tags with the Default scope tag in both cleaners", () => {
    expect(cleanSettingsCatalogPolicy(template()).roleScopeTagIds).toEqual(["0"]);
    expect((cleanPolicyRecursively(template()) as Record<string, unknown>).roleScopeTagIds).toEqual(["0"]);
  });

  it("does not add scope tags to a template that has none", () => {
    const withoutTags = template();
    delete withoutTags.roleScopeTagIds;

    expect(cleanSettingsCatalogPolicy(withoutTags)).not.toHaveProperty("roleScopeTagIds");
    expect(cleanPolicyRecursively(withoutTags)).not.toHaveProperty("roleScopeTagIds");
  });

  it("sends only the Default scope tag when it creates an app protection policy", async () => {
    const postNoRetry = vi.fn().mockResolvedValue({ id: "new-id" });
    const client = { postNoRetry } as unknown as GraphClient;

    await createAppProtectionPolicy(client, {
      "@odata.type": "#microsoft.graph.androidManagedAppProtection",
      displayName: "[IHD] Policy",
      description: "",
      roleScopeTagIds: [...SOURCE_TENANT_TAGS],
    } as AppProtectionPolicy);

    expect(postNoRetry.mock.calls[0][1].roleScopeTagIds).toEqual(["0"]);
  });

  it.each([
    ["CIS group policy configuration", buildCISGroupPolicyConfigurationPayload],
    ["CIS security intent", buildCISSecurityIntentPayload],
  ])("sends only the Default scope tag in the %s payload", (_name, build) => {
    expect(scopeTagsIn(build(template()))).toEqual([["0"]]);
  });

  it.each([
    ["Settings Catalog policy", createSettingsCatalogPolicy],
    ["device configuration policy", createDeviceConfigurationPolicy],
    ["driver update profile", createDriverUpdateProfile],
    ["baseline compliance policy", createBaselineCompliancePolicy],
    ["CIS compliance policy", createCISCompliancePolicy],
    ["V2 compliance policy", createV2CompliancePolicy],
    ["CIS device configuration", createCISDeviceConfiguration],
  ])("sends only the Default scope tag when it creates a %s", async (_name, create) => {
    const post = vi.fn().mockResolvedValue({ id: "new-id" });
    const client = { post, get: vi.fn().mockResolvedValue({ value: [] }) } as unknown as GraphClient;

    await create(client, template({ scheduledActionsForRule: [] }));

    const bodies = post.mock.calls.map(([, body]) => body);
    expect(bodies.length).toBeGreaterThan(0);
    for (const tags of scopeTagsIn(bodies)) expect(tags).toEqual(["0"]);
    expect(JSON.stringify(bodies)).not.toContain('"2"');
  });
});
