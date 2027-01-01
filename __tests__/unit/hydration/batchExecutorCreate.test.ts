import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const {
  mockGetCachedTemplates,
  mockGetAllTemplateCacheKeys,
  mockDetectCISPolicyType,
} = vi.hoisted(() => ({
  mockGetCachedTemplates: vi.fn(),
  mockGetAllTemplateCacheKeys: vi.fn(),
  mockDetectCISPolicyType: vi.fn(),
}));

vi.mock("@/lib/templates/loader", async () => {
  const actual = await vi.importActual("@/lib/templates/loader");
  return {
    ...actual,
    getAllTemplateCacheKeys: mockGetAllTemplateCacheKeys,
    getCachedTemplates: mockGetCachedTemplates,
  };
});

vi.mock("@/lib/hydration/policyDetection", async () => {
  const actual = await vi.importActual("@/lib/hydration/policyDetection");
  return {
    ...actual,
    detectCISPolicyType: mockDetectCISPolicyType,
  };
});

import { executeTasksInBatches } from "@/lib/hydration/batchExecutor";
import { CONDITIONAL_ACCESS_POLICIES_ENDPOINT } from "@/lib/graph/conditionalAccess";
import { fetchDynamicGroups, fetchStaticGroups } from "@/lib/templates/loader";
import { serveTemplateFiles } from "../../helpers/templateFiles";

type ConditionalAccessTemplate = Record<string, unknown>;
type MockGraphClient = ExecutionContext["client"] & {
  batch: ReturnType<typeof vi.fn>;
  getCollection: ReturnType<typeof vi.fn>;
};

function mockConditionalAccessTemplate(template: ConditionalAccessTemplate): void {
  mockGetCachedTemplates.mockImplementation((category?: string) => {
    if (category === "conditionalAccess") {
      return [template];
    }
    return undefined;
  });
}

function accountRecoveryConditionalAccessTemplate(policyName: string): ConditionalAccessTemplate {
  return {
    displayName: policyName,
    state: "disabled",
    sessionControls: null,
    conditions: {
      locations: null,
      applications: {
        includeApplications: [],
        includeUserActions: ["urn:user:accountrecovery"],
        networkAccess: null,
      },
    },
    grantControls: {
      operator: "AND",
      builtInControls: ["verifiedID"],
      "authenticationStrength@odata.context": "https://graph.microsoft.com/beta/$metadata#conditionalAccess/templates('template-id')/details/grantControls/authenticationStrength/$entity",
      authenticationStrength: null,
    },
  };
}

function createConditionalAccessTask(id: string, itemName: string): HydrationTask {
  return {
    id,
    category: "conditionalAccess",
    operation: "create",
    itemName,
    status: "pending",
  };
}

function createBatchClient({
  batchResult,
  batchError,
  getCollection = vi.fn().mockResolvedValue([]),
}: {
  batchResult?: unknown;
  batchError?: Error;
  getCollection?: ReturnType<typeof vi.fn>;
} = {}): MockGraphClient {
  const batch = batchError
    ? vi.fn().mockRejectedValue(batchError)
    : vi.fn().mockResolvedValue(batchResult ?? {
        responses: [{ id: "req-0", status: 201, body: { id: "created-id" } }],
      });

  return {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    getCollection,
    patch: vi.fn(),
    batch,
  } as unknown as MockGraphClient;
}

function createCreateContext(
  client: ExecutionContext["client"],
  overrides: Partial<ExecutionContext> = {}
): ExecutionContext {
  return {
    client,
    operationMode: "create",
    isPreview: false,
    stopOnFirstError: false,
    cachedConditionalAccessPolicies: [],
    ...overrides,
  };
}

describe("executeTasksInBatches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips preview create for conditional access when the tenant cache has an existing policy", async () => {
    const policyName = "[IHD] Require password change for high-risk users";

    mockConditionalAccessTemplate({
      displayName: policyName,
      state: "disabled",
      conditions: {},
      grantControls: { operator: "OR", builtInControls: ["mfa"] },
    });
    const task = createConditionalAccessTask("batch-preview-existing-ca", policyName);
    const client = createBatchClient();
    const context = createCreateContext(client, {
      isPreview: true,
      cachedConditionalAccessPolicies: [{ id: "ca-id", displayName: policyName }],
    });

    const results = await executeTasksInBatches([task], context);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      success: false,
      skipped: true,
      error: "Already exists",
    });
    expect(task.skipKind).toBe("noOp");
    expect(client.getCollection).not.toHaveBeenCalled();
    expect(client.batch).not.toHaveBeenCalled();
  });

  it("skips preview create for CIS security intents when the tenant cache has an existing policy", async () => {
    const policyName = "[IHD] Baseline - MacOS - Firewall";

    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "cisBaseline") {
        return [
          {
            "@odata.type": "#microsoft.graph.deviceManagementIntent",
            displayName: policyName,
            description: "",
            templateId: "template-1",
            roleScopeTagIds: ["0"],
            settings: [],
          },
        ];
      }
      if (category === "cisBaseline-cis-endpoint-security") {
        return [
          {
            "@odata.type": "#microsoft.graph.deviceManagementIntent",
            displayName: policyName,
            description: "",
            templateId: "template-1",
            roleScopeTagIds: ["0"],
            settings: [],
          },
        ];
      }
      return undefined;
    });
    mockDetectCISPolicyType.mockReturnValue("SecurityIntent");
    mockGetAllTemplateCacheKeys.mockReturnValue([
      "intune-hydration-templates-cisBaseline-cis-endpoint-security",
    ]);

    const task: HydrationTask = {
      id: "batch-preview-existing-security-intent",
      category: "cisBaseline",
      operation: "create",
      itemName: policyName,
      status: "pending",
    };

    const client = {
      get: vi.fn(),
      post: vi.fn(),
      delete: vi.fn(),
      getCollection: vi.fn(),
      patch: vi.fn(),
      batch: vi.fn(),
    } as unknown as ExecutionContext["client"];

    const context: ExecutionContext = {
      client,
      operationMode: "create",
      isPreview: true,
      stopOnFirstError: false,
      cachedSecurityIntents: [{ id: "intent-id", displayName: policyName }],
    };

    const results = await executeTasksInBatches([task], context);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      success: false,
      skipped: true,
      error: `SecurityIntent "${policyName}" already exists`,
    });
    expect(client.getCollection).not.toHaveBeenCalled();
    expect(client.batch).not.toHaveBeenCalled();
  });

  it("resolves CIS batch templates by selected file path when display names collide", async () => {
    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "cisBaseline") {
        return [
          {
            displayName: "[IHD] Duplicate CIS Policy",
            name: "[IHD] Duplicate CIS Policy",
            description: "first",
            platforms: "windows10",
            technologies: "mdm",
            settings: [],
            _cisFilePath: "cis/path-a.json",
          },
          {
            displayName: "[IHD] Duplicate CIS Policy",
            name: "[IHD] Duplicate CIS Policy",
            description: "second",
            platforms: "windows10",
            technologies: "mdm",
            settings: [],
            _cisFilePath: "cis/path-b.json",
          },
        ];
      }
      return undefined;
    });
    mockGetAllTemplateCacheKeys.mockReturnValue(["intune-hydration-templates-cisBaseline"]);
    mockDetectCISPolicyType.mockReturnValue("SettingsCatalog");

    const task: HydrationTask = {
      id: "batch-create-cis-path",
      category: "cisBaseline",
      operation: "create",
      itemName: "[IHD] Duplicate CIS Policy",
      templatePath: "cis/path-b.json",
      status: "pending",
    };
    const client = createBatchClient();
    const context = createCreateContext(client, { cachedSettingsCatalogPolicies: [] });

    await executeTasksInBatches([task], context);

    expect(client.batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          body: expect.objectContaining({
            description: expect.stringContaining("second"),
          }),
        }),
      ],
      "beta"
    );
  });

  it("resolves OpenIntuneBaseline batch templates by selected file path when names collide", async () => {
    const policyName = "[IHD] Duplicate OIB Policy";
    const template = (description: string, path: string) => ({
      name: policyName,
      displayName: policyName,
      description,
      platforms: "windows10",
      technologies: "mdm",
      _oibPolicyType: "SettingsCatalog",
      _oibFilePath: path,
      settings: [],
    });
    mockGetCachedTemplates.mockImplementation((category?: string) =>
      category === "baseline"
        ? [template("first", "WINDOWS/SettingsCatalog/a.json"), template("second", "WINDOWS/SettingsCatalog/b.json")]
        : undefined
    );

    const task: HydrationTask = {
      id: "batch-create-oib-path",
      category: "baseline",
      operation: "create",
      itemName: policyName,
      templatePath: "WINDOWS/SettingsCatalog/b.json",
      status: "pending",
    };
    const client = createBatchClient();

    await executeTasksInBatches([task], createCreateContext(client, { cachedSettingsCatalogPolicies: [] }));

    expect(client.batch).toHaveBeenCalledWith(
      [expect.objectContaining({ body: expect.objectContaining({ description: expect.stringContaining("second") }) })],
      "beta"
    );
  });

  it("replaces OIB organization placeholders in batch Settings Catalog requests", async () => {
    const policyName = "[IHD] OneDrive configuration";
    const tenantId = "12345678-1234-1234-1234-123456789abc";
    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "baseline") {
        return [
          {
            name: policyName,
            displayName: policyName,
            description: "Imported by Intune Hydration Kit",
            platforms: "windows10",
            technologies: "mdm",
            _oibPolicyType: "SettingsCatalog",
            settings: [
              {
                settingInstance: {
                  simpleSettingValue: { value: "%OrganizationId%" },
                },
              },
            ],
          },
        ];
      }
      return undefined;
    });

    const task: HydrationTask = {
      id: "batch-create-oib-onedrive",
      category: "baseline",
      operation: "create",
      itemName: policyName,
      status: "pending",
    };
    const client = createBatchClient();

    await executeTasksInBatches([task], createCreateContext(client, { tenantId, cachedSettingsCatalogPolicies: [] }));

    expect(client.batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          body: expect.objectContaining({
            settings: [
              expect.objectContaining({
                settingInstance: {
                  simpleSettingValue: { value: tenantId },
                },
              }),
            ],
          }),
        }),
      ],
      "beta"
    );
  });

  it("blocks an OIB batch create with an unfilled placeholder, as Import-IntuneBaseline does", async () => {
    const policyName = "[IHD] OIB Unfilled Placeholder";
    mockGetCachedTemplates.mockImplementation((category?: string) =>
      category === "baseline"
        ? [
            {
              name: policyName,
              displayName: policyName,
              description: "Imported by Intune Hydration Kit",
              platforms: "windows10",
              technologies: "mdm",
              _oibPolicyType: "SettingsCatalog",
              // Without a tenant ID, %OrganizationId% stays unfilled.
              settings: [{ settingInstance: { simpleSettingValue: { value: "%OrganizationId%" } } }],
            },
          ]
        : undefined
    );
    const task: HydrationTask = { id: "oib-placeholder", category: "baseline", operation: "create", itemName: policyName, status: "pending" };
    const client = createBatchClient();

    const results = await executeTasksInBatches([task], createCreateContext(client, { cachedSettingsCatalogPolicies: [] }));

    expect(client.batch).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: "Requires customization: unfilled placeholder(s): %OrganizationId%",
    });
  });

  it("does not send a create batch again when the batch request fails with an unknown outcome", async () => {
    const policyName = "[IHD] Require password change for high-risk users";

    mockConditionalAccessTemplate({
      displayName: policyName,
      state: "disabled",
      conditions: {},
      grantControls: { operator: "OR", builtInControls: ["mfa"] },
    });
    const task = createConditionalAccessTask("batch-create-http-failure", policyName);
    const batchError = new TypeError("Failed to fetch");
    const client = createBatchClient({ batchError });
    const context = createCreateContext(client);

    const results = await executeTasksInBatches([task], context);

    expect(client.batch).toHaveBeenCalledTimes(1);
    expect(client.batch).toHaveBeenCalledWith(expect.any(Array), "v1.0");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      success: false,
      skipped: false,
      error: expect.stringMatching(/^Failed to fetch \(Outcome unknown/),
    });
  });

  it("routes preview conditional access creates through the beta batch endpoint", async () => {
    const policyName = "[IHD] Secure account recovery with identity verification (Preview)";

    mockConditionalAccessTemplate(accountRecoveryConditionalAccessTemplate(policyName));
    const task = createConditionalAccessTask("batch-create-preview-ca-beta", policyName);
    const client = createBatchClient({
      batchResult: {
        responses: [{ id: "req-0", status: 201, body: { id: "preview-ca-id" } }],
      },
    });
    const context = createCreateContext(client);

    const results = await executeTasksInBatches([task], context);

    expect(client.batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          method: "POST",
          url: CONDITIONAL_ACCESS_POLICIES_ENDPOINT,
          body: expect.objectContaining({
            displayName: policyName,
            grantControls: expect.objectContaining({
              builtInControls: ["verifiedID"],
            }),
          }),
        }),
      ],
      "beta"
    );

    const batchMock = vi.mocked(client.batch);
    const requests = batchMock.mock.calls[0][0] as Array<{ body: Record<string, unknown> }>;
    const requestBody = requests[0].body;
    expect(requestBody).not.toHaveProperty("sessionControls");

    const conditions = requestBody.conditions as Record<string, unknown>;
    expect(conditions).not.toHaveProperty("locations");

    const applications = conditions.applications as Record<string, unknown>;
    expect(applications).not.toHaveProperty("networkAccess");
    expect(applications).toHaveProperty("includeUserActions", ["urn:user:accountrecovery"]);

    const grantControls = requestBody.grantControls as Record<string, unknown>;
    expect(grantControls).not.toHaveProperty("authenticationStrength@odata.context");
    expect(grantControls).not.toHaveProperty("authenticationStrength");
    expect(grantControls).toHaveProperty("builtInControls", ["verifiedID"]);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      success: true,
      skipped: false,
      createdId: "preview-ca-id",
    });
  });

  it("routes preview-named stable conditional access creates through the v1.0 batch endpoint", async () => {
    const policyName = "[IHD] Require compliant device (Preview)";

    mockConditionalAccessTemplate({
      displayName: policyName,
      state: "disabled",
      conditions: {
        applications: {
          includeApplications: ["All"],
        },
      },
      grantControls: {
        operator: "OR",
        builtInControls: ["mfa"],
      },
    });
    const task = createConditionalAccessTask("batch-create-preview-named-stable-ca-v1", policyName);
    const client = createBatchClient({
      batchResult: {
        responses: [{ id: "req-0", status: 201, body: { id: "stable-ca-id" } }],
      },
    });
    const context = createCreateContext(client);

    await executeTasksInBatches([task], context);

    expect(client.batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          method: "POST",
          url: CONDITIONAL_ACCESS_POLICIES_ENDPOINT,
          body: expect.objectContaining({
            displayName: policyName,
            grantControls: expect.objectContaining({
              builtInControls: ["mfa"],
            }),
          }),
        }),
      ],
      "v1.0"
    );
  });

  it("logs diagnostics for malformed conditional access batch create failures", async () => {
    const policyName = "[IHD] Secure account recovery with identity verification (Preview)";
    const malformedMessage = "The server could not process the request because it is malformed or incorrect.";
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      mockConditionalAccessTemplate(accountRecoveryConditionalAccessTemplate(policyName));
      const task = createConditionalAccessTask("batch-create-preview-ca-malformed", policyName);
      const client = createBatchClient({
        batchResult: {
          responses: [
            {
              id: "req-0",
              status: 400,
              body: {
                error: {
                  code: "BadRequest",
                  message: malformedMessage,
                },
              },
            },
          ],
        },
      });
      const context = createCreateContext(client);

      const results = await executeTasksInBatches([task], context);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[BatchExecutor] Conditional Access create failed diagnostics:",
        expect.objectContaining({
          task: expect.objectContaining({
            id: "batch-create-preview-ca-malformed",
            itemName: policyName,
            category: "conditionalAccess",
          }),
          request: expect.objectContaining({
            id: "req-0",
            method: "POST",
            url: CONDITIONAL_ACCESS_POLICIES_ENDPOINT,
            apiVersion: "beta",
            body: expect.objectContaining({
              displayName: policyName,
              grantControls: expect.objectContaining({
                builtInControls: ["verifiedID"],
              }),
            }),
          }),
          response: expect.objectContaining({
            id: "req-0",
            status: 400,
            code: "BadRequest",
            message: malformedMessage,
          }),
        })
      );
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        success: false,
        skipped: false,
        error: malformedMessage,
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("skips AccountRecovery policies when the tenant is not authorized for the private preview", async () => {
    const policyName = "[IHD] Secure account recovery with identity verification (Preview)";
    const malformedMessage = "The server could not process the request because it is malformed or incorrect.";
    const innerMessage = "1101: The tenant must be explicitly authorized to use the private preview feature: AccountRecovery.";
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      mockConditionalAccessTemplate(accountRecoveryConditionalAccessTemplate(policyName));

      const onTaskComplete = vi.fn();
      const onTaskError = vi.fn();
      const task = createConditionalAccessTask("batch-create-account-recovery-private-preview", policyName);
      const client = createBatchClient({
        batchResult: {
          responses: [
            {
              id: "req-0",
              status: 400,
              body: {
                error: {
                  code: "BadRequest",
                  message: malformedMessage,
                  innerError: {
                    message: innerMessage,
                  },
                },
              },
            },
          ],
        },
      });
      const context = createCreateContext(client, {
        onTaskComplete,
        onTaskError,
      });

      const results = await executeTasksInBatches([task], context);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        success: false,
        skipped: true,
        error: "Requires tenant authorization for Microsoft Graph private preview feature: AccountRecovery",
      });
      expect(task).toMatchObject({
        status: "skipped",
        error: "Requires tenant authorization for Microsoft Graph private preview feature: AccountRecovery",
      });
      expect(onTaskComplete).toHaveBeenCalledWith(task);
      expect(onTaskError).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it.each([
    [
      "1267: Cannot create or update Conditional Access policies that target agents. This capability requires a Microsoft Agent 365 or Microsoft 365 E7 license. Upgrade your organization's license and try again.",
      "Requires a Microsoft Agent 365 or Microsoft 365 E7 license",
    ],
    [
      "1342: Targeting 'AllAgentIdUsers' in the users condition is no longer supported. Please use the agents includeAgentUsers condition to target all agent users.",
      "Microsoft Graph no longer accepts the 'AllAgentIdUsers' users condition that this template uses, so the policy cannot be created until the template is updated",
    ],
  ])("reports a refused agent policy as blocked, not failed: %s", async (innerMessage, reason) => {
    const policyName = "[IHD] Block all agent identities from accessing resources";
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      mockConditionalAccessTemplate(accountRecoveryConditionalAccessTemplate(policyName));

      const onTaskComplete = vi.fn();
      const onTaskError = vi.fn();
      const task = createConditionalAccessTask("batch-create-agent-policy", policyName);
      const client = createBatchClient({
        batchResult: {
          responses: [
            {
              id: "req-0",
              status: 400,
              body: { error: { code: "BadRequest", message: "Bad request", innerError: { message: innerMessage } } },
            },
          ],
        },
      });
      const context = createCreateContext(client, { onTaskComplete, onTaskError });

      const results = await executeTasksInBatches([task], context);

      expect(results).toEqual([expect.objectContaining({ success: false, skipped: true, skipKind: "blocked", error: reason })]);
      expect(task).toMatchObject({ status: "skipped", skipKind: "blocked", error: reason });
      expect(onTaskComplete).toHaveBeenCalledWith(task);
      expect(onTaskError).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  describe("refusal texts (the same rule as the module: only a 400 response is a refusal)", () => {
    const PRIVATE_PREVIEW_TEXT = "1101: The tenant must be explicitly authorized to use the private preview feature: AccountRecovery.";
    const PRIVATE_PREVIEW_REASON = "Requires tenant authorization for Microsoft Graph private preview feature: AccountRecovery";
    const POLICY_NAME = "[IHD] Block all agent identities from accessing resources";
    const ITEM_NAME = "[IHD] Refused Item";
    const settingsCatalogTemplate = { displayName: ITEM_NAME, name: ITEM_NAME, description: "d", platforms: "windows10", technologies: "mdm", settings: [] };

    // The template of each category that sends its creates through the batch create branch.
    // Compliance and the other categories always use the sequential path.
    const BATCH_CREATE_TEMPLATES = {
      conditionalAccess: () => accountRecoveryConditionalAccessTemplate(POLICY_NAME),
      groups: () => ({ displayName: ITEM_NAME, description: "d", membershipRule: '(device.deviceOSType -eq "Windows")' }),
      filters: () => ({ displayName: ITEM_NAME, description: "d", platform: "windows10AndLater", rule: '(device.osVersion -startsWith "10.0")' }),
      baseline: () => ({ ...settingsCatalogTemplate, _oibPolicyType: "SettingsCatalog", _oibFilePath: "WINDOWS/SettingsCatalog/refused.json" }),
      cisBaseline: () => ({ ...settingsCatalogTemplate, _cisFilePath: "cis/refused.json" }),
    } as const;

    // 1267 and 1342 apply to Conditional Access only. 1101 applies to every category.
    type BatchCreateCategory = keyof typeof BATCH_CREATE_TEMPLATES;
    const CASES: Array<[category: BatchCreateCategory, innerMessage: string, reason: string]> = [
      ["conditionalAccess", "1267: Cannot create or update Conditional Access policies that target agents. This capability requires a Microsoft Agent 365 or Microsoft 365 E7 license.", "Requires a Microsoft Agent 365 or Microsoft 365 E7 license"],
      ["conditionalAccess", "1342: Targeting 'AllAgentIdUsers' in the users condition is no longer supported.", "Microsoft Graph no longer accepts the 'AllAgentIdUsers' users condition that this template uses, so the policy cannot be created until the template is updated"],
      ...(Object.keys(BATCH_CREATE_TEMPLATES) as BatchCreateCategory[]).map(
        (category): [BatchCreateCategory, string, string] => [category, PRIVATE_PREVIEW_TEXT, PRIVATE_PREVIEW_REASON]
      ),
    ];

    function refusedCreate(category: BatchCreateCategory, status: number, innerMessage: string) {
      mockGetCachedTemplates.mockImplementation((templateCategory?: string) =>
        templateCategory === category ? [BATCH_CREATE_TEMPLATES[category]()] : undefined
      );
      mockGetAllTemplateCacheKeys.mockReturnValue(["intune-hydration-templates-cisBaseline"]);
      mockDetectCISPolicyType.mockReturnValue("SettingsCatalog");
      const task: HydrationTask = {
        id: `refused-${category}-${status}`,
        category,
        operation: "create",
        itemName: category === "conditionalAccess" ? POLICY_NAME : ITEM_NAME,
        status: "pending",
      };
      const client = createBatchClient({
        batchResult: {
          responses: [
            { id: "req-0", status, body: { error: { code: "BadRequest", message: "Bad request", innerError: { message: innerMessage } } } },
          ],
        },
      });
      const onTaskComplete = vi.fn();
      const onTaskError = vi.fn();
      const context = createCreateContext(client, {
        cachedIntuneGroups: [],
        cachedFilters: [],
        cachedSettingsCatalogPolicies: [],
        onTaskComplete,
        onTaskError,
      });
      return { task, context, onTaskComplete, onTaskError };
    }

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "log").mockImplementation(() => undefined);
    });

    it.each(CASES)("skips a %s create with a 400 refusal as blocked: %s", async (category, innerMessage, reason) => {
      const { task, context, onTaskError } = refusedCreate(category, 400, innerMessage);

      const results = await executeTasksInBatches([task], context);

      expect((context.client as MockGraphClient).batch).toHaveBeenCalledTimes(1);
      expect(results).toEqual([expect.objectContaining({ success: false, skipped: true, skipKind: "blocked", error: reason, errorStatus: 400 })]);
      expect(task).toMatchObject({ status: "skipped", skipKind: "blocked", error: reason });
      expect(onTaskError).not.toHaveBeenCalled();
    });

    it.each(CASES.flatMap(([category, innerMessage]) => [403, 404].map((status) => [category, status, innerMessage] as const)))(
      "fails a %s create with status %i and a refusal text: %s",
      async (category, status, innerMessage) => {
        const { task, context, onTaskError } = refusedCreate(category, status, innerMessage);

        const results = await executeTasksInBatches([task], context);

        expect((context.client as MockGraphClient).batch).toHaveBeenCalledTimes(1);
        expect(results).toEqual([expect.objectContaining({ success: false, skipped: false, errorStatus: status })]);
        expect(task.status).toBe("failed");
        expect(task.skipKind).toBeUndefined();
        expect(onTaskError).toHaveBeenCalledWith(task, expect.any(Error));
      }
    );
  });

  it("normalizes the marker separator in batch bodies for bundled dynamic and static group templates", async () => {
    const dynamicGroupName = "[IHD] Intune - Autopilot Devices";
    const staticGroupName = "[IHD] Intune - Assignment Ring Pilot Users";
    const restoreFetch = serveTemplateFiles();
    const [dynamicGroups, staticGroups] = await Promise.all([
      fetchDynamicGroups(),
      fetchStaticGroups(),
    ]).finally(restoreFetch);

    const dynamicTemplate = dynamicGroups.find((group) => group.displayName === dynamicGroupName);
    const staticTemplate = staticGroups.find((group) => group.displayName === staticGroupName);
    expect(dynamicTemplate?.description).toBe(
      "All devices enrolled via Windows Autopilot - Imported by Intune Hydration Kit"
    );
    expect(staticTemplate?.description).toBe(
      "Users targeted for the pilot phase of Windows Update for Business and Driver Updates - Imported by Intune Hydration Kit"
    );
    expect(staticTemplate?.requiresServicePrincipalOwner).toBeFalsy();

    mockGetCachedTemplates.mockImplementation((category?: string) =>
      category === "groups" ? [...dynamicGroups, ...staticGroups] : undefined
    );

    const tasks: HydrationTask[] = [
      {
        id: "batch-create-bundled-dynamic-group",
        category: "groups",
        operation: "create",
        itemName: dynamicGroupName,
        status: "pending",
      },
      {
        id: "batch-create-bundled-static-group",
        category: "groups",
        operation: "create",
        itemName: staticGroupName,
        status: "pending",
      },
    ];
    const client = createBatchClient({
      batchResult: {
        responses: [
          { id: "req-0", status: 201, body: { id: "dynamic-group-id" } },
          { id: "req-1", status: 201, body: { id: "static-group-id" } },
        ],
      },
    });
    const context = createCreateContext(client, { cachedIntuneGroups: [] });

    const results = await executeTasksInBatches(tasks, context);

    expect(results.map((result) => result.success)).toEqual([true, true]);
    expect(client.batch).toHaveBeenCalledTimes(1);
    expect(client.batch).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          method: "POST",
          url: "/groups",
          body: expect.objectContaining({
            displayName: dynamicGroupName,
            description: "All devices enrolled via Windows Autopilot - Imported by Intune Hydration Kit",
            groupTypes: ["DynamicMembership"],
          }),
        }),
        expect.objectContaining({
          method: "POST",
          url: "/groups",
          body: expect.objectContaining({
            displayName: staticGroupName,
            description:
              "Users targeted for the pilot phase of Windows Update for Business and Driver Updates - Imported by Intune Hydration Kit",
            groupTypes: [],
          }),
        }),
      ],
      "v1.0"
    );

    const requests = client.batch.mock.calls[0][0] as Array<{ body: { description: string } }>;
    for (const request of requests) {
      expect(request.body.description.endsWith(" - Imported by Intune Hydration Kit")).toBe(true);
    }
  });

  it("substitutes %OrganizationId% and skips unfilled placeholders for CIS batch creates", async () => {
    const tenantId = "12345678-1234-1234-1234-123456789abc";
    const orgPolicyName = "[IHD] CIS OneDrive OrgId";
    const placeholderPolicyName = "[IHD] CIS Unfilled Placeholder";

    mockGetAllTemplateCacheKeys.mockReturnValue(["intune-hydration-templates-cisBaseline-default"]);
    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "cisBaseline-default") {
        return [
          {
            name: orgPolicyName,
            description: "OneDrive CIS",
            settings: [
              {
                settingInstance: {
                  simpleSettingValue: { value: "%OrganizationId%" },
                },
              },
            ],
          },
          {
            name: placeholderPolicyName,
            description: "Needs customization",
            settings: [
              {
                settingInstance: {
                  simpleSettingValue: { value: "<YOUR_DOMAIN>" },
                },
              },
            ],
          },
        ];
      }
      return undefined;
    });
    mockDetectCISPolicyType.mockReturnValue("SettingsCatalog");

    const tasks: HydrationTask[] = [
      {
        id: "cis-org-1",
        category: "cisBaseline",
        operation: "create",
        itemName: orgPolicyName,
        status: "pending",
      },
      {
        id: "cis-placeholder-1",
        category: "cisBaseline",
        operation: "create",
        itemName: placeholderPolicyName,
        status: "pending",
      },
    ];
    const client = createBatchClient({
      batchResult: {
        responses: [{ id: "req-0", status: 201, body: { id: "cis-org-created" } }],
      },
    });
    const context = createCreateContext(client, {
      tenantId,
      cachedSettingsCatalogPolicies: [],
    });

    const results = await executeTasksInBatches(tasks, context);

    expect(client.batch).toHaveBeenCalledTimes(1);
    const batchRequests = client.batch.mock.calls[0][0] as Array<{ body: { name: string; settings: Array<{ settingInstance: { simpleSettingValue: { value: string } } }> } }>;
    expect(batchRequests).toHaveLength(1);
    expect(batchRequests[0].body.name).toBe(orgPolicyName);
    expect(batchRequests[0].body.settings[0].settingInstance.simpleSettingValue.value).toBe(tenantId);

    const placeholderResult = results.find((result) => result.task.id === "cis-placeholder-1");
    expect(placeholderResult).toMatchObject({
      success: false,
      skipped: true,
      skipKind: "blocked",
      error: "Requires customization: unfilled placeholder(s): <YOUR_DOMAIN>",
    });
  });

  it("reports already-existing CIS policies as noOp in batch mode even when the template has placeholders", async () => {
    const existingPolicyName = "[IHD] CIS Customized Existing Batch Policy";

    mockGetAllTemplateCacheKeys.mockReturnValue(["intune-hydration-templates-cisBaseline-default"]);
    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "cisBaseline-default") {
        return [
          {
            name: existingPolicyName,
            description: "Customized in tenant",
            settings: [
              {
                settingInstance: {
                  simpleSettingValue: { value: "YOURDOMAIN" },
                },
              },
            ],
          },
        ];
      }
      return undefined;
    });
    mockDetectCISPolicyType.mockReturnValue("SettingsCatalog");

    const task: HydrationTask = {
      id: "cis-existing-placeholder-1",
      category: "cisBaseline",
      operation: "create",
      itemName: existingPolicyName,
      status: "pending",
    };
    const client = createBatchClient({});
    const context = createCreateContext(client, {
      cachedSettingsCatalogPolicies: [{ id: "existing-batch-id", name: existingPolicyName }],
    });

    const results = await executeTasksInBatches([task], context);

    expect(client.batch).not.toHaveBeenCalled();
    expect(results).toEqual([
      expect.objectContaining({
        skipped: true,
        skipKind: "noOp",
        error: expect.stringContaining("already exists"),
      }),
    ]);
  });

  it("deduplicates same-name CIS templates queued from different files within one batch run", async () => {
    const duplicateName = "[IHD] Smartscreen Enhanced Phishing Protection";
    const pathA = "4.0 - CIS Benchmarks/Intune Win11/Smartscreen Enhanced Phishing Protection.json";
    const pathB = "8.0 - Windows 11 Benchmarks/Smartscreen Enhanced Phishing Protection.json";

    mockGetAllTemplateCacheKeys.mockReturnValue(["intune-hydration-templates-cisBaseline-default"]);
    mockGetCachedTemplates.mockImplementation((category?: string) => {
      if (category === "cisBaseline-default") {
        return [
          { name: duplicateName, description: "Copy A", _cisFilePath: pathA },
          { name: duplicateName, description: "Copy B", _cisFilePath: pathB },
        ];
      }
      return undefined;
    });
    mockDetectCISPolicyType.mockReturnValue("SettingsCatalog");

    const tasks: HydrationTask[] = [
      { id: "cis-dup-1", category: "cisBaseline", operation: "create", itemName: duplicateName, templatePath: pathA, status: "pending" },
      { id: "cis-dup-2", category: "cisBaseline", operation: "create", itemName: duplicateName, templatePath: pathB, status: "pending" },
    ];
    const client = createBatchClient({
      batchResult: {
        responses: [{ id: "req-0", status: 201, body: { id: "cis-created-once" } }],
      },
    });
    const context = createCreateContext(client, { cachedSettingsCatalogPolicies: [] });

    const results = await executeTasksInBatches(tasks, context);

    expect(client.batch).toHaveBeenCalledTimes(1);
    const batchRequests = client.batch.mock.calls[0][0] as Array<{ body: { name: string } }>;
    expect(batchRequests).toHaveLength(1);
    expect(batchRequests[0].body.name).toBe(duplicateName);

    const dupResult = results.find((r) => r.task.id === "cis-dup-2");
    expect(dupResult).toMatchObject({
      skipped: true,
      skipKind: "noOp",
      error: expect.stringContaining("duplicate template already queued"),
    });
  });
});
