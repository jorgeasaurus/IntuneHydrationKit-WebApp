"use client";

import { useCallback, useEffect, useState } from "react";
import { AuthSessionExpiredError } from "@/lib/auth/authUtils";
import { createGraphClient } from "@/lib/graph/client";
import { validatePrerequisites } from "@/lib/graph/prerequisites";
import type {
  PrerequisiteCheckResult,
  PrerequisiteCheckStatus,
  PrerequisiteValidationStep,
} from "@/types/prerequisites";

export type ValidationTraceState = Record<
  PrerequisiteValidationStep,
  PrerequisiteCheckStatus
>;

function getStatusFromResult(result: PrerequisiteCheckResult): PrerequisiteCheckStatus {
  if (result.errors.length > 0) return "error";
  if (result.warnings.length > 0) return "warning";
  return "success";
}

function createErrorResult(error: unknown): PrerequisiteCheckResult {
  const isSessionExpired =
    error instanceof Error && error.message.includes("sign in");
  const message =
    error instanceof AuthSessionExpiredError
      ? error.message
      : isSessionExpired
        ? "Your session has expired. Please sign out and sign in again."
        : error instanceof Error
          ? error.message
          : "Unknown error";

  return {
    organization: null,
    licenses: null,
    permissions: null,
    isValid: false,
    warnings: [],
    errors: [message],
    timestamp: new Date(),
  };
}

function createPendingTrace(): ValidationTraceState {
  return {
    organization: "pending",
    intuneLicense: "pending",
    conditionalAccess: "pending",
    driverUpdates: "pending",
  };
}

function createTraceFromResult(result: PrerequisiteCheckResult): ValidationTraceState {
  return {
    organization: result.organization ? "success" : "error",
    intuneLicense: result.licenses?.hasIntuneLicense ? "success" : "error",
    conditionalAccess: !result.licenses
      ? "error"
      : result.licenses.hasPremiumP2License
        ? "success"
        : "warning",
    driverUpdates: !result.licenses
      ? "error"
      : result.licenses.hasWindowsDriverUpdateLicense
        ? "success"
        : "warning",
  };
}

export interface UseTenantPrerequisitesOptions {
  tenantId: string;
  homeAccountId: string;
  cachedResult: PrerequisiteCheckResult | undefined;
  onResult: (result: PrerequisiteCheckResult) => void;
}

export interface UseTenantPrerequisitesResult {
  isLoading: boolean;
  prerequisiteStatus: PrerequisiteCheckStatus;
  validationTrace: ValidationTraceState;
  recheck: () => Promise<void>;
}

/**
 * Validate tenant prerequisites through Graph and keep the wizard result synchronized
 * with the active signed-in tenant/account.
 */
export function useTenantPrerequisites({
  tenantId,
  homeAccountId,
  cachedResult,
  onResult,
}: UseTenantPrerequisitesOptions): UseTenantPrerequisitesResult {
  const [isLoading, setIsLoading] = useState(false);
  const [prerequisiteStatus, setPrerequisiteStatus] = useState<PrerequisiteCheckStatus>(
    cachedResult ? getStatusFromResult(cachedResult) : "pending",
  );
  const [validationTrace, setValidationTrace] = useState<ValidationTraceState>(() =>
    cachedResult ? createTraceFromResult(cachedResult) : createPendingTrace(),
  );

  const runPrerequisiteValidation = useCallback(
    async (showLoadingState: boolean): Promise<void> => {
      try {
        if (showLoadingState) {
          setIsLoading(true);
        }
        setPrerequisiteStatus("checking");
        setValidationTrace(createPendingTrace());

        if (!tenantId || !homeAccountId) {
          throw new AuthSessionExpiredError();
        }

        const graphClient = createGraphClient({
          tenantId,
          homeAccountId,
        });
        const result = await validatePrerequisites(graphClient, (progress) => {
          setValidationTrace((current) => ({
            ...current,
            [progress.step]: progress.status,
          }));
        });
        onResult(result);
        setPrerequisiteStatus(getStatusFromResult(result));
        setValidationTrace(createTraceFromResult(result));
      } catch (error) {
        const errorResult = createErrorResult(error);
        console.error("Failed to validate prerequisites:", error);
        setPrerequisiteStatus("error");
        onResult(errorResult);
        setValidationTrace(createTraceFromResult(errorResult));
      } finally {
        setIsLoading(false);
      }
    },
    [homeAccountId, onResult, tenantId],
  );

  useEffect(() => {
    if (!tenantId || !homeAccountId) {
      return;
    }
    const cachedOrgId = cachedResult?.organization?.id;
    const isStale = Boolean(cachedOrgId && tenantId && cachedOrgId !== tenantId);
    if (!cachedResult || isStale) {
      void runPrerequisiteValidation(true);
    }
  }, [cachedResult, homeAccountId, runPrerequisiteValidation, tenantId]);

  const recheck = useCallback(async (): Promise<void> => {
    if (!tenantId || !homeAccountId) return;
    await runPrerequisiteValidation(false);
  }, [homeAccountId, runPrerequisiteValidation, tenantId]);

  return {
    isLoading,
    prerequisiteStatus,
    validationTrace,
    recheck,
  };
}
