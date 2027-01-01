/**
 * Cross-repository discriminated unions for Intune Hydration Kit.
 *
 * Parity with the PowerShell module's closed wire unions (AuthSession,
 * HydrationOutcome, LookupResult, DeleteDecision) and smoke-results.v1.
 *
 * Layer rule: types/ is the bottom layer and must never import outside types/.
 * Runtime Zod 4 schemas live in lib/hydration/unionSchemas.ts using the CSP-safe
 * jitless wrapper (@/lib/utils/zod).
 */

/**
 * Exhaustiveness helper for discriminated union switch statements.
 * Fails at compile time if any union member is unhandled and throws at runtime
 * if an invalid value reaches the branch.
 */
export function assertNever(
  value: never,
  context = "Unexpected union variant",
): never {
  throw new Error(`${context}: ${JSON.stringify(value)}`);
}

// ============================================================================
// Shared Closed Union Literals
// ============================================================================

export type CloudEnvironment =
  | "Global"
  | "USGov"
  | "USGovDoD"
  | "Germany"
  | "China";

export type LookupMatchType = "Exact" | "Normalized" | "LegacyUnprefixed";

export type DeleteSkipReason =
  | "TemplateNameSetMissing"
  | "TemplateNameNotInScope"
  | "ImportPrefixMissing"
  | "NotHydrationKitObject";

// ============================================================================
// 1. AuthSession
// ============================================================================

export type AuthSession =
  | {
      kind: "Disconnected";
    }
  | {
      kind: "Interactive";
      tenantId: string;
      environment: CloudEnvironment;
      accessTokenScopes: string[];
      hasRefreshToken: boolean;
      tokenExpiresAt?: string;
      tokenAuthorityHost?: string;
      tokenClientId?: string;
    }
  | {
      kind: "AppOnly";
      tenantId: string;
      environment: CloudEnvironment;
      accessTokenScopes: string[];
      clientId?: string;
    }
  | {
      kind: "DelegatedToken";
      tenantId: string;
      environment: CloudEnvironment;
      accessTokenScopes: string[];
    };

// ============================================================================
// 2. HydrationOutcome (1:1 wire parity with smoke/smoke-results.schema.json)
// ============================================================================

export interface SmokeItemBase {
  category: string;
  templatePath: string | null;
  name: string;
  rawName: string | null;
  objectType: string | null;
  graphStatus: number | null;
  graphCode: string | null;
  subCode: string | null;
  message: string | null;
  id: string | null;
  attempts?: number;
}

export type HydrationOutcome =
  | (SmokeItemBase & {
      outcome: "created";
    })
  | (SmokeItemBase & {
      outcome: "updated";
    })
  | (SmokeItemBase & {
      outcome: "deleted";
    })
  | (SmokeItemBase & {
      outcome: "would-create";
    })
  | (SmokeItemBase & {
      outcome: "would-delete";
    })
  | (SmokeItemBase & {
      outcome: "skipped-exists";
    })
  | (SmokeItemBase & {
      outcome: "skipped-gated";
    })
  | (SmokeItemBase & {
      outcome: "skipped-inuse";
    })
  | (SmokeItemBase & {
      outcome: "skipped-other";
    })
  | (SmokeItemBase & {
      outcome: "failed";
    });

export interface SmokeResultsV1 {
  schema: "smoke-results.v1";
  tool: "module" | "webapp";
  toolVersion: string | null;
  toolSha: string | null;
  catalogSha: string | null;
  slice: "core" | "apps" | "cis";
  phase: "create" | "delete-plan" | "delete";
  mode: "offline" | "dry-run" | "live";
  prefix: string;
  aborted: boolean;
  abortMessage: string | null;
  items: HydrationOutcome[];
}

export type HydrationOutcomeClass = "mutation" | "preview" | "skip" | "error";

// ============================================================================
// 3. LookupResult<T> (fail-closed lookup discrimination)
// ============================================================================

export type LookupFound<T = undefined> = [T] extends [undefined]
  ? {
      kind: "Found";
      id: string;
      displayName: string;
      matchType: LookupMatchType;
    }
  : {
      kind: "Found";
      id: string;
      displayName: string;
      matchType: LookupMatchType;
      item: T;
    };

export type LookupResult<T = undefined> =
  | LookupFound<T>
  | {
      kind: "NotFound";
      queriedName: string | null;
    }
  | {
      kind: "Failed";
      queriedName: string | null;
      message: string;
      httpStatus?: number;
      errorCode?: string;
    };

// ============================================================================
// 4. DeleteDecision
// ============================================================================

export type DeleteDecision =
  | {
      kind: "Delete";
      message: string;
      matchesTemplateName: true;
    }
  | {
      kind: "NeedsMarkerVerification";
      message: string;
      matchesTemplateName: true;
    }
  | {
      kind: "Skip";
      reason: DeleteSkipReason;
      message: string;
      matchesTemplateName: boolean;
    }
  | {
      kind: "VerificationFailed";
      message: string;
      matchesTemplateName: boolean;
      httpStatus?: number;
      errorCode?: string;
    };
