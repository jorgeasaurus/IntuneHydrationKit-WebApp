import { describe, expect, it } from "vitest";
import {
  assertNever,
  type AuthSession,
  type DeleteDecision,
  type HydrationOutcome,
  type LookupResult,
} from "@/types/unions";
import {
  AuthSessionSchema,
  DeleteDecisionSchema,
  HydrationOutcomeSchema,
  LookupResultSchema,
  SmokeResultsV1Schema,
  canSafelyCreateAfterLookup,
  classifyHydrationOutcome,
  describeAuthSession,
  summarizeDeleteDecision,
} from "@/lib/hydration/unionSchemas";

function makeBaseSmokeItem() {
  return {
    category: "groups",
    templatePath: null,
    name: "All Windows",
    rawName: "[IHD] All Windows",
    objectType: "DynamicGroup",
    graphStatus: null,
    graphCode: null,
    subCode: null,
    message: "Created",
    id: "id-1",
  };
}

describe("cross-repo discriminated unions & CSP-safe Zod 4 schemas", () => {
  describe("assertNever", () => {
    it("throws a descriptive error with serialized value when reached at runtime", () => {
      const bogus = { kind: "Unknown" } as never;
      expect(() => assertNever(bogus)).toThrow(
        'Unexpected union variant: {"kind":"Unknown"}',
      );
      expect(() => assertNever(bogus, "Unhandled DeleteDecision")).toThrow(
        'Unhandled DeleteDecision: {"kind":"Unknown"}',
      );
    });
  });

  describe("AuthSession", () => {
    it("accepts all 4 valid AuthSession variants and formats summaries", () => {
      const disconnected: AuthSession = AuthSessionSchema.parse({
        kind: "Disconnected",
      });
      const interactive: AuthSession = AuthSessionSchema.parse({
        kind: "Interactive",
        tenantId: "11111111-1111-1111-1111-111111111111",
        environment: "Global",
        accessTokenScopes: ["DeviceManagementConfiguration.ReadWrite.All"],
        hasRefreshToken: true,
        tokenExpiresAt: "2027-01-01T15:00:00Z",
        tokenAuthorityHost: "login.microsoftonline.com",
        tokenClientId: "client-id-1",
      });
      const appOnly: AuthSession = AuthSessionSchema.parse({
        kind: "AppOnly",
        tenantId: "11111111-1111-1111-1111-111111111111",
        environment: "USGov",
        accessTokenScopes: ["Group.ReadWrite.All"],
        clientId: "app-client-1",
      });
      const delegated: AuthSession = AuthSessionSchema.parse({
        kind: "DelegatedToken",
        tenantId: "11111111-1111-1111-1111-111111111111",
        environment: "China",
        accessTokenScopes: [],
      });

      expect(describeAuthSession(disconnected)).toBe("Not connected");
      expect(describeAuthSession(interactive)).toBe(
        "Interactive(11111111-1111-1111-1111-111111111111, Global, refresh=true)",
      );
      expect(describeAuthSession(appOnly)).toBe(
        "AppOnly(11111111-1111-1111-1111-111111111111, USGov)",
      );
      expect(describeAuthSession(delegated)).toBe(
        "DelegatedToken(11111111-1111-1111-1111-111111111111, China)",
      );
    });

    it("rejects illegal combinations and extra keys strictly", () => {
      expect(
        AuthSessionSchema.safeParse({
          kind: "Disconnected",
          tenantId: "should-not-be-allowed",
        }).success,
      ).toBe(false);

      expect(
        AuthSessionSchema.safeParse({
          kind: "AppOnly",
          tenantId: "11111111-1111-1111-1111-111111111111",
          environment: "Global",
          accessTokenScopes: [],
          hasRefreshToken: true,
        }).success,
      ).toBe(false);

      expect(
        AuthSessionSchema.safeParse({
          kind: "Interactive",
          tenantId: "",
          environment: "Global",
          accessTokenScopes: [],
          hasRefreshToken: false,
        }).success,
      ).toBe(false);
    });
  });

  describe("HydrationOutcome & SmokeResultsV1", () => {
    it("accepts all 10 closed wire variants and classifies them exhaustively", () => {
      const outcomes: Array<[HydrationOutcome["outcome"], ReturnType<typeof classifyHydrationOutcome>]> = [
        ["created", "mutation"],
        ["updated", "mutation"],
        ["deleted", "mutation"],
        ["would-create", "preview"],
        ["would-delete", "preview"],
        ["skipped-exists", "skip"],
        ["skipped-gated", "skip"],
        ["skipped-inuse", "skip"],
        ["skipped-other", "skip"],
        ["failed", "error"],
      ];

      for (const [outcome, expectedClass] of outcomes) {
        const parsed = HydrationOutcomeSchema.parse({
          ...makeBaseSmokeItem(),
          outcome,
        });
        expect(classifyHydrationOutcome(parsed)).toBe(expectedClass);
      }

      const withAttempts = HydrationOutcomeSchema.parse({
        ...makeBaseSmokeItem(),
        category: "win32Apps",
        outcome: "created",
        attempts: 2,
      });
      expect(withAttempts.outcome === "created" && withAttempts.attempts).toBe(2);

      const failedWithAttempts = HydrationOutcomeSchema.parse({
        ...makeBaseSmokeItem(),
        category: "win32Apps",
        outcome: "failed",
        graphStatus: 400,
        graphCode: "BadRequest",
        subCode: "1342",
        attempts: 3,
      });
      expect(
        failedWithAttempts.outcome === "failed" && failedWithAttempts.attempts,
      ).toBe(3);
    });

    it("rejects attempts: null, attempts: 0, attempts on non-create/fail variants, and extra noise keys", () => {
      expect(
        HydrationOutcomeSchema.safeParse({
          ...makeBaseSmokeItem(),
          outcome: "created",
          attempts: null,
        }).success,
      ).toBe(false);

      expect(
        HydrationOutcomeSchema.safeParse({
          ...makeBaseSmokeItem(),
          outcome: "created",
          attempts: 0,
        }).success,
      ).toBe(false);

      expect(
        HydrationOutcomeSchema.safeParse({
          ...makeBaseSmokeItem(),
          outcome: "deleted",
          attempts: 1,
        }).success,
      ).toBe(false);

      expect(
        HydrationOutcomeSchema.safeParse({
          ...makeBaseSmokeItem(),
          outcome: "created",
          Kind: "Created",
        }).success,
      ).toBe(false);

      expect(
        HydrationOutcomeSchema.safeParse({
          ...makeBaseSmokeItem(),
          outcome: "failed",
          subCode: "not-digits",
        }).success,
      ).toBe(false);
    });

    it("validates a complete smoke-results.v1 envelope strictly", () => {
      const envelope = {
        schema: "smoke-results.v1",
        tool: "webapp",
        toolVersion: "2.6.158",
        toolSha: "a6d0309",
        catalogSha: "deadbeef",
        slice: "core",
        phase: "create",
        mode: "live",
        prefix: "[IHD] ",
        aborted: false,
        abortMessage: null,
        items: [
          { ...makeBaseSmokeItem(), outcome: "created" },
          {
            ...makeBaseSmokeItem(),
            outcome: "skipped-gated",
            graphStatus: 403,
            graphCode: "Forbidden",
            subCode: "1267",
          },
        ],
      };

      const parsed = SmokeResultsV1Schema.parse(envelope);
      expect(parsed.items).toHaveLength(2);

      expect(
        SmokeResultsV1Schema.safeParse({
          ...envelope,
          extraField: true,
        }).success,
      ).toBe(false);
    });
  });

  describe("LookupResult<T>", () => {
    it("enforces fail-closed create gating and supports typed item payloads", () => {
      const found = LookupResultSchema.parse({
        kind: "Found",
        id: "obj-1",
        displayName: "[IHD] All Windows",
        matchType: "Exact",
      });
      const notFound = LookupResultSchema.parse({
        kind: "NotFound",
        queriedName: "[IHD] All Windows",
      });
      const failed = LookupResultSchema.parse({
        kind: "Failed",
        queriedName: "[IHD] All Windows",
        message: "429 Throttled",
        httpStatus: 429,
        errorCode: "TooManyRequests",
      });

      expect(canSafelyCreateAfterLookup(found)).toBe(false);
      expect(canSafelyCreateAfterLookup(notFound)).toBe(true);
      expect(canSafelyCreateAfterLookup(failed)).toBe(false);

      const typedFound: LookupResult<{ id: string; rule: string }> = {
        kind: "Found",
        id: "obj-1",
        displayName: "[IHD] All Windows",
        matchType: "Normalized",
        item: { id: "obj-1", rule: "(device.deviceOSType -eq \"Windows\")" },
      };
      expect(canSafelyCreateAfterLookup(typedFound)).toBe(false);
      expect(typedFound.kind === "Found" && typedFound.item.rule).toContain(
        "Windows",
      );

      expect(
        LookupResultSchema.safeParse({
          kind: "NotFound",
          queriedName: "[IHD] All Windows",
          id: "should-not-exist",
        }).success,
      ).toBe(false);
    });
  });

  describe("DeleteDecision", () => {
    it("validates all 4 variants and rejects malformed combinations strictly", () => {
      const allow: DeleteDecision = DeleteDecisionSchema.parse({
        kind: "Delete",
        message: "Kit marker verified",
        matchesTemplateName: true,
      });
      const verify: DeleteDecision = DeleteDecisionSchema.parse({
        kind: "NeedsMarkerVerification",
        message: "Re-read object before delete",
        matchesTemplateName: true,
      });
      const skip: DeleteDecision = DeleteDecisionSchema.parse({
        kind: "Skip",
        reason: "NotHydrationKitObject",
        message: "not created by Intune Hydration Kit",
        matchesTemplateName: true,
      });
      const failed: DeleteDecision = DeleteDecisionSchema.parse({
        kind: "VerificationFailed",
        message: "Graph 503",
        httpStatus: 503,
        errorCode: "ServiceUnavailable",
      });

      expect(summarizeDeleteDecision(allow)).toBe("DELETE: Kit marker verified");
      expect(summarizeDeleteDecision(verify)).toBe(
        "VERIFY: Re-read object before delete",
      );
      expect(summarizeDeleteDecision(skip)).toBe(
        "SKIP(NotHydrationKitObject): not created by Intune Hydration Kit",
      );
      expect(summarizeDeleteDecision(failed)).toBe("FAIL(503): Graph 503");

      expect(
        DeleteDecisionSchema.safeParse({
          kind: "Delete",
          message: "Bad decision",
          matchesTemplateName: false,
        }).success,
      ).toBe(false);

      expect(
        DeleteDecisionSchema.safeParse({
          kind: "Skip",
          reason: "InvalidReason",
          message: "nope",
          matchesTemplateName: false,
        }).success,
      ).toBe(false);
    });
  });
});
