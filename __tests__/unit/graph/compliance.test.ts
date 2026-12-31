import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphClient } from "@/lib/graph/client";
import {
  compliancePolicyExists,
  createCompliancePolicy,
} from "@/lib/graph/compliance";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";
import type { CompliancePolicy } from "@/types/graph";

function makePolicy(overrides: Partial<CompliancePolicy> = {}): CompliancePolicy {
  return {
    "@odata.type": "#microsoft.graph.windows10CompliancePolicy",
    id: "policy-id",
    displayName: "Windows 11 - Security Baseline",
    description: HYDRATION_MARKER,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("graph/compliance", () => {
  it("checks policy existence with a case-insensitive display name", async () => {
    const allPolicies = [
      makePolicy({ id: "1" }),
      makePolicy({ id: "2", displayName: "Manual Policy", description: "Manual", "@odata.type": "#manual" }),
      makePolicy({ id: "3", displayName: "ANDROID BASELINE", "@odata.type": "#android" }),
    ];
    const getCollection = vi
      .fn()
      .mockResolvedValueOnce(allPolicies)
      .mockResolvedValueOnce(allPolicies);
    const client = { getCollection } as unknown as GraphClient;

    await expect(compliancePolicyExists(client, "android baseline")).resolves.toBe(true);
    await expect(compliancePolicyExists(client, "missing policy")).resolves.toBe(false);

    expect(getCollection).toHaveBeenNthCalledWith(1, "/deviceManagement/deviceCompliancePolicies");
  });

  it("creates a missing custom compliance script with defaults", async () => {
    const getCollection = vi.fn().mockResolvedValue([]);
    const post = vi
      .fn()
      .mockResolvedValueOnce({ id: "script-2", displayName: "Created Script" })
      .mockResolvedValueOnce(makePolicy({ id: "created" }));
    const client = { getCollection, post } as unknown as GraphClient;

    await createCompliancePolicy(
      client,
      makePolicy({
        deviceCompliancePolicyScript: {},
        deviceCompliancePolicyScriptDefinition: {
          detectionScriptContentBase64: "ZGV0ZWN0",
          runAs32Bit: true,
          enforceSignatureCheck: true,
          rules: { setting: "value" },
        },
      })
    );

    expect(post).toHaveBeenCalledWith("/deviceManagement/deviceComplianceScripts", {
      displayName: "Windows 11 - Security Baseline Script",
      description: "",
      publisher: "Publisher",
      runAs32Bit: true,
      runAsAccount: "system",
      enforceSignatureCheck: true,
      detectionScriptContent: "ZGV0ZWN0",
    }, "beta", expect.any(Function));
  });

  it("sends the script platform for a macOS policy and passes the run interval through", async () => {
    const getCollection = vi.fn().mockResolvedValue([]);
    const post = vi
      .fn()
      .mockResolvedValueOnce({ id: "script-mac" })
      .mockResolvedValueOnce(makePolicy({ id: "created" }))
      .mockResolvedValueOnce({ id: "script-mac-2" })
      .mockResolvedValueOnce(makePolicy({ id: "created-2" }));
    const client = { getCollection, post } as unknown as GraphClient;
    const macOS = (definition: Record<string, unknown>, script: Record<string, unknown> = {}) =>
      makePolicy({
        "@odata.type": "#microsoft.graph.macOSCompliancePolicy",
        displayName: "macOS Custom",
        deviceCompliancePolicyScript: script,
        deviceCompliancePolicyScriptDefinition: {
          detectionScriptContentBase64: "ZGV0ZWN0",
          rules: { Rules: [] },
          ...definition,
        },
      });

    // No platform in the definition: a macOS policy defaults the script to macOS.
    await createCompliancePolicy(client, macOS({}, { runIntervalInMinutes: "60" }));
    // A platform in the definition is sent as it is.
    await createCompliancePolicy(client, macOS({ platform: "macOS" }));

    expect(post.mock.calls[0]?.[1]).toMatchObject({ displayName: "macOS Custom Script", platform: "macOS" });
    expect(post.mock.calls[1]?.[1]).toMatchObject({
      deviceCompliancePolicyScript: { deviceComplianceScriptId: "script-mac", runIntervalInMinutes: 60 },
    });
    expect(post.mock.calls[2]?.[1]).toMatchObject({ platform: "macOS" });
    expect(post.mock.calls[3]?.[1]).toMatchObject({ deviceCompliancePolicyScript: { deviceComplianceScriptId: "script-mac-2" } });
    expect((post.mock.calls[3]?.[1] as { deviceCompliancePolicyScript: object }).deviceCompliancePolicyScript).not.toHaveProperty(
      "runIntervalInMinutes"
    );
  });

  it("omits a non-string platform and a non-numeric run interval", async () => {
    const getCollection = vi.fn().mockResolvedValue([]);
    const post = vi.fn().mockResolvedValueOnce({ id: "script-win" }).mockResolvedValueOnce(makePolicy({ id: "created" }));
    const client = { getCollection, post } as unknown as GraphClient;

    await createCompliancePolicy(
      client,
      makePolicy({
        deviceCompliancePolicyScript: { runIntervalInMinutes: "hourly" },
        deviceCompliancePolicyScriptDefinition: { platform: 7, detectionScriptContentBase64: "ZGV0ZWN0", rules: { Rules: [] } },
      })
    );

    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("platform");
    expect(post.mock.calls[1]?.[1]).toMatchObject({
      deviceCompliancePolicyScript: { deviceComplianceScriptId: "script-win", rulesContent: expect.any(String) },
    });
    expect((post.mock.calls[1]?.[1] as { deviceCompliancePolicyScript: object }).deviceCompliancePolicyScript).not.toHaveProperty(
      "runIntervalInMinutes"
    );
  });

  it("creates a compliance policy without mutating the original payload and cleans invalid script references", async () => {
    const post = vi.fn().mockResolvedValue(makePolicy({ id: "created" }));
    const client = { post } as unknown as GraphClient;
    const policy = makePolicy({
      description: "Existing description",
      deviceCompliancePolicyScript: {
        deviceComplianceScriptId: "script-id",
        rulesContent: "cnVsZXM=",
        displayName: "remove-me",
      },
    });

    await createCompliancePolicy(client, policy);

    expect(post).toHaveBeenCalledWith(
      "/deviceManagement/deviceCompliancePolicies",
      expect.objectContaining({
        description: `Existing description - ${HYDRATION_MARKER}`,
        deviceCompliancePolicyScript: {
          deviceComplianceScriptId: "script-id",
          rulesContent: "cnVsZXM=",
        },
      })
    );
    expect(policy).toEqual(
      makePolicy({
        description: "Existing description",
        deviceCompliancePolicyScript: {
          deviceComplianceScriptId: "script-id",
          rulesContent: "cnVsZXM=",
          displayName: "remove-me",
        },
      })
    );
  });

  it("reuses an existing custom compliance script and posts resolved rules content", async () => {
    const post = vi.fn().mockResolvedValue(makePolicy({ id: "created" }));
    const getCollection = vi.fn().mockResolvedValue([{ id: "script-123", displayName: "Baseline Script" }]);
    const client = { getCollection, post } as unknown as GraphClient;
    const policy = makePolicy({
      description: "",
      deviceCompliancePolicyScript: { displayName: "ignore-me" },
      deviceCompliancePolicyScriptDefinition: {
        displayName: "Baseline Script",
        detectionScriptContentBase64: "ZGV0ZWN0",
        rules: { setting: "value" },
      },
    });

    await createCompliancePolicy(client, policy);

    expect(post).toHaveBeenCalledWith(
      "/deviceManagement/deviceCompliancePolicies",
      expect.objectContaining({
        description: HYDRATION_MARKER,
        deviceCompliancePolicyScript: {
          deviceComplianceScriptId: "script-123",
          rulesContent: Buffer.from(JSON.stringify({ setting: "value" }), "utf8").toString("base64"),
        },
      })
    );
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("deviceCompliancePolicyScriptDefinition");
  });

  it("throws helpful errors for incomplete custom compliance script definitions", async () => {
    const client = {
      getCollection: vi.fn().mockResolvedValue([]),
      post: vi.fn().mockResolvedValue({ id: "script-created" }),
    } as unknown as GraphClient;

    await expect(
      createCompliancePolicy(
        client,
        makePolicy({
          deviceCompliancePolicyScript: {},
          deviceCompliancePolicyScriptDefinition: {
            rules: { setting: "value" },
          },
        })
      )
    ).rejects.toThrow('Custom Compliance policy "Windows 11 - Security Baseline" missing detectionScriptContentBase64');

    await expect(
      createCompliancePolicy(
        client,
        makePolicy({
          deviceCompliancePolicyScript: {},
          deviceCompliancePolicyScriptDefinition: {
            detectionScriptContentBase64: "ZGV0ZWN0",
          },
        })
      )
    ).rejects.toThrow('Custom Compliance policy "Windows 11 - Security Baseline" missing rules');
  });

});
