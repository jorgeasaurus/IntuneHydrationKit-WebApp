/**
 * CSP-safe Zod 4 runtime schemas for cross-repository discriminated unions.
 *
 * Uses @/lib/utils/zod (jitless mode) to satisfy the production Content-Security-Policy
 * without 'unsafe-eval'. Compile-time `satisfies z.ZodType<T>` checks guarantee strict
 * 1:1 structural parity with types/unions.ts.
 */

import { z } from "@/lib/utils/zod";
import {
  assertNever,
  type AuthSession,
  type CloudEnvironment,
  type DeleteDecision,
  type DeleteSkipReason,
  type HydrationOutcome,
  type HydrationOutcomeClass,
  type LookupMatchType,
  type LookupResult,
  type SmokeResultsV1,
} from "@/types/unions";

// ============================================================================
// Shared Closed Union Schemas
// ============================================================================

export const CloudEnvironmentSchema = z.enum([
  "Global",
  "USGov",
  "USGovDoD",
  "Germany",
  "China",
]) satisfies z.ZodType<CloudEnvironment>;

export const LookupMatchTypeSchema = z.enum([
  "Exact",
  "Normalized",
  "LegacyUnprefixed",
]) satisfies z.ZodType<LookupMatchType>;

export const DeleteSkipReasonSchema = z.enum([
  "TemplateNameSetMissing",
  "TemplateNameNotInScope",
  "ImportPrefixMissing",
  "NotHydrationKitObject",
]) satisfies z.ZodType<DeleteSkipReason>;

// ============================================================================
// 1. AuthSession
// ============================================================================

export const AuthSessionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("Disconnected"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("Interactive"),
      tenantId: z.string().min(1),
      environment: CloudEnvironmentSchema,
      accessTokenScopes: z.array(z.string()),
      hasRefreshToken: z.boolean(),
      tokenExpiresAt: z.string().datetime({ offset: true }).optional(),
      tokenAuthorityHost: z.string().min(1).optional(),
      tokenClientId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("AppOnly"),
      tenantId: z.string().min(1),
      environment: CloudEnvironmentSchema,
      accessTokenScopes: z.array(z.string()),
      clientId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("DelegatedToken"),
      tenantId: z.string().min(1),
      environment: CloudEnvironmentSchema,
      accessTokenScopes: z.array(z.string()),
    })
    .strict(),
]) satisfies z.ZodType<AuthSession>;

export function describeAuthSession(session: AuthSession): string {
  switch (session.kind) {
    case "Disconnected":
      return "Not connected";
    case "Interactive":
      return `Interactive(${session.tenantId}, ${session.environment}, refresh=${session.hasRefreshToken})`;
    case "AppOnly":
      return `AppOnly(${session.tenantId}, ${session.environment})`;
    case "DelegatedToken":
      return `DelegatedToken(${session.tenantId}, ${session.environment})`;
    default:
      return assertNever(session, "Unhandled AuthSession");
  }
}

// ============================================================================
// 2. HydrationOutcome & SmokeResultsV1
// ============================================================================

const SmokeItemBaseShape = {
  category: z.string().min(1),
  templatePath: z.string().nullable(),
  name: z.string().min(1),
  rawName: z.string().nullable(),
  objectType: z.string().nullable(),
  graphStatus: z.number().int().nullable(),
  graphCode: z.string().nullable(),
  subCode: z
    .string()
    .regex(/^[0-9]{3,5}$/)
    .nullable(),
  message: z.string().nullable(),
  id: z.string().nullable(),
};

export const HydrationOutcomeSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("created"),
      attempts: z.number().int().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("updated"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("deleted"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("would-create"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("would-delete"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("skipped-exists"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("skipped-gated"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("skipped-inuse"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("skipped-other"),
    })
    .strict(),
  z
    .object({
      ...SmokeItemBaseShape,
      outcome: z.literal("failed"),
      attempts: z.number().int().min(1).optional(),
    })
    .strict(),
]) satisfies z.ZodType<HydrationOutcome>;

export const SmokeResultsV1Schema = z
  .object({
    schema: z.literal("smoke-results.v1"),
    tool: z.enum(["module", "webapp"]),
    toolVersion: z.string().nullable(),
    toolSha: z.string().nullable(),
    catalogSha: z.string().nullable(),
    slice: z.enum(["core", "apps", "cis"]),
    phase: z.enum(["create", "delete-plan", "delete"]),
    mode: z.enum(["offline", "dry-run", "live"]),
    prefix: z.string().min(1),
    aborted: z.boolean(),
    abortMessage: z.string().nullable(),
    items: z.array(HydrationOutcomeSchema),
  })
  .strict() satisfies z.ZodType<SmokeResultsV1>;

export function classifyHydrationOutcome(
  item: HydrationOutcome,
): HydrationOutcomeClass {
  switch (item.outcome) {
    case "created":
    case "updated":
    case "deleted":
      return "mutation";
    case "would-create":
    case "would-delete":
      return "preview";
    case "skipped-exists":
    case "skipped-gated":
    case "skipped-inuse":
    case "skipped-other":
      return "skip";
    case "failed":
      return "error";
    default:
      return assertNever(item, "Unhandled HydrationOutcome");
  }
}

// ============================================================================
// 3. LookupResult
// ============================================================================

export const LookupResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("Found"),
      id: z.string().min(1),
      displayName: z.string().min(1),
      matchType: LookupMatchTypeSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("NotFound"),
      queriedName: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("Failed"),
      queriedName: z.string().min(1),
      message: z.string().min(1),
      httpStatus: z.number().int().optional(),
      errorCode: z.string().min(1).optional(),
    })
    .strict(),
]) satisfies z.ZodType<LookupResult>;

export function canSafelyCreateAfterLookup<T = undefined>(
  result: LookupResult<T>,
): boolean {
  switch (result.kind) {
    case "NotFound":
      return true;
    case "Found":
    case "Failed":
      // Fail-closed: never create when object exists OR lookup failed
      return false;
    default:
      return assertNever(result, "Unhandled LookupResult");
  }
}

// ============================================================================
// 4. DeleteDecision
// ============================================================================

export const DeleteDecisionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("Delete"),
      message: z.string().min(1),
      matchesTemplateName: z.literal(true),
    })
    .strict(),
  z
    .object({
      kind: z.literal("NeedsMarkerVerification"),
      message: z.string().min(1),
      matchesTemplateName: z.literal(true),
    })
    .strict(),
  z
    .object({
      kind: z.literal("Skip"),
      reason: DeleteSkipReasonSchema,
      message: z.string().min(1),
      matchesTemplateName: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("VerificationFailed"),
      message: z.string().min(1),
      httpStatus: z.number().int().optional(),
      errorCode: z.string().min(1).optional(),
    })
    .strict(),
]) satisfies z.ZodType<DeleteDecision>;

export function summarizeDeleteDecision(decision: DeleteDecision): string {
  switch (decision.kind) {
    case "Delete":
      return `DELETE: ${decision.message}`;
    case "NeedsMarkerVerification":
      return `VERIFY: ${decision.message}`;
    case "Skip":
      return `SKIP(${decision.reason}): ${decision.message}`;
    case "VerificationFailed":
      return `FAIL(${decision.httpStatus ?? "unknown"}): ${decision.message}`;
    default:
      return assertNever(decision, "Unhandled DeleteDecision");
  }
}
