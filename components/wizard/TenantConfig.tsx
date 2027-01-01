/* oxlint-disable react-doctor/no-giant-component -- tenant readiness UI keeps auth, prerequisite status, and the fixed cloud statement in one step. */
"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useActiveAccount } from "@/hooks/useActiveAccount";
import {
  useTenantPrerequisites,
  type ValidationTraceState,
} from "@/hooks/useTenantPrerequisites";
import { Button } from "@/components/ui/button";
import { SensitiveData } from "@/components/SensitiveData";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  PrerequisiteCheckResult,
  PrerequisiteCheckStatus,
} from "@/types/prerequisites";
import { useWizardState } from "@/hooks/useWizardState";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  KeyRound,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import {
  PrerequisiteTrace,
  type PrerequisiteTraceItem,
} from "@/components/wizard/PrerequisiteTrace";

const CLOUD_ENVIRONMENT_LABEL = "Global (commercial) cloud";
const POWERSHELL_MODULE_URL = "https://github.com/jorgeasaurus/IntuneHydrationKit";

const subscribeToUserLocale = () => () => {};
const getUserLocale = () => navigator.language;
const getServerLocale = () => null;

type HealthCheckContext = {
  prerequisiteResult: PrerequisiteCheckResult | null;
  validationTrace: ValidationTraceState;
};

function getOrganizationCheck({
  prerequisiteResult,
  validationTrace,
}: HealthCheckContext): PrerequisiteTraceItem {
  return {
    id: "organization",
    title: "Graph connectivity",
    value:
      validationTrace.organization === "checking" ? (
        "Querying the organization endpoint…"
      ) : validationTrace.organization === "pending" ? (
        "Queued"
      ) : (
        <SensitiveData
          value={prerequisiteResult?.organization?.displayName}
          fallback="Organization unavailable"
        />
      ),
    detail: prerequisiteResult?.organization
      ? "Connected to the selected tenant and organization endpoint."
      : "Confirm the app can resolve tenant organization details.",
    status: validationTrace.organization,
    icon: Cloud,
  };
}

function getIntuneLicenseCheck({
  prerequisiteResult,
  validationTrace,
}: HealthCheckContext): PrerequisiteTraceItem {
  const licenses = prerequisiteResult?.licenses;
  return {
    id: "intuneLicense",
    title: "Intune license",
    value:
      validationTrace.intuneLicense === "checking"
        ? "Reading subscribed service plans…"
        : validationTrace.intuneLicense === "pending"
          ? "Queued"
          : !licenses
            ? "License check failed"
            : licenses.hasIntuneLicense
              ? `${licenses.intuneServicePlans.length} service plan(s)`
              : "No qualifying license",
    detail: !licenses
      ? "License details could not be retrieved. Review the validation error and run the checks again."
      : licenses.hasIntuneLicense
        ? licenses.intuneServicePlans.join(", ")
        : "An Intune-capable subscription is required before execution can continue.",
    status: validationTrace.intuneLicense,
    icon: ShieldCheck,
  };
}

function getConditionalAccessCheck({
  prerequisiteResult,
  validationTrace,
}: HealthCheckContext): PrerequisiteTraceItem {
  const licenses = prerequisiteResult?.licenses;
  return {
    id: "conditionalAccess",
    title: "Conditional Access readiness",
    value:
      validationTrace.conditionalAccess === "checking"
        ? "Evaluating Entra entitlements…"
        : validationTrace.conditionalAccess === "pending"
          ? "Queued"
          : !licenses
            ? "License check failed"
            : licenses.hasPremiumP2License
              ? "Risk-based CA supported"
              : licenses.hasConditionalAccessLicense
                ? "Basic CA only"
                : "CA will be skipped",
    detail: !licenses
      ? "Conditional Access licensing could not be evaluated. Review the validation error and run the checks again."
      : licenses.hasPremiumP2License
        ? "Premium P2 found for advanced Conditional Access templates."
        : licenses.hasConditionalAccessLicense
          ? "P1-equivalent licensing exists, but risk-based templates will be skipped."
          : "No qualifying Entra ID Premium license detected for Conditional Access creation.",
    status: validationTrace.conditionalAccess,
    icon: Sparkles,
  };
}

function getDriverUpdatesCheck({
  prerequisiteResult,
  validationTrace,
}: HealthCheckContext): PrerequisiteTraceItem {
  const licenses = prerequisiteResult?.licenses;
  return {
    id: "driverUpdates",
    title: "Driver update profiles",
    value:
      validationTrace.driverUpdates === "checking"
        ? "Evaluating Windows entitlements…"
        : validationTrace.driverUpdates === "pending"
          ? "Queued"
          : !licenses
            ? "License check failed"
            : licenses.hasWindowsDriverUpdateLicense
              ? "Windows entitlement detected"
              : "Will be skipped",
    detail: !licenses
      ? "Windows entitlement licensing could not be evaluated. Review the validation error and run the checks again."
      : licenses.hasWindowsDriverUpdateLicense
        ? "Windows E3/E5-compatible licensing is available for driver update templates."
        : "Windows Driver Update profiles require Windows Enterprise or equivalent Microsoft 365 licensing.",
    status: validationTrace.driverUpdates,
    icon: KeyRound,
  };
}

function TenantValidationNotices({
  hasAccount,
  prerequisiteStatus,
  prerequisiteResult,
}: {
  hasAccount: boolean;
  prerequisiteStatus: PrerequisiteCheckStatus;
  prerequisiteResult: PrerequisiteCheckResult | null;
}): React.JSX.Element {
  return (
    <>
      {hasAccount && (
        <div className="space-y-3 border-t border-border/70 pt-4">
          {prerequisiteStatus === "success" && prerequisiteResult && (
            <Alert className="border-emerald-300/45 bg-emerald-500/18 text-emerald-50">
              <CheckCircle2 className="size-4 text-emerald-200" />
              <AlertTitle className="text-emerald-50">
                All prerequisites met
              </AlertTitle>
              <AlertDescription className="text-emerald-100">
                Validation passed. You have the baseline licensing needed to
                continue with this wizard.
              </AlertDescription>
            </Alert>
          )}

          {prerequisiteStatus === "warning" && prerequisiteResult && (
            <Alert className="border-amber-300/40 bg-slate-950/80 text-amber-50 backdrop-blur-xl [&>svg]:text-amber-200">
              <AlertTriangle className="size-4 text-amber-200" />
              <AlertTitle className="text-amber-50">
                Prerequisites met with warnings
              </AlertTitle>
              <AlertDescription className="text-amber-100">
                <div className="mt-2 space-y-2 text-sm">
                  {prerequisiteResult.warnings.map((warning) => (
                    <div key={warning} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-3 flex-shrink-0 text-amber-200" />
                      <span>{warning}</span>
                    </div>
                  ))}
                </div>
              </AlertDescription>
            </Alert>
          )}

          {prerequisiteStatus === "error" && prerequisiteResult && (
            <Alert role="alert" className="border-red-400/40 bg-slate-950/80 text-red-50 backdrop-blur-xl [&>svg]:text-red-200">
              <XCircle className="size-4 text-red-200" />
              <AlertTitle className="text-red-50">
                Prerequisite check failed
              </AlertTitle>
              <AlertDescription className="text-red-100">
                <div className="mt-2 space-y-2 text-sm">
                  {prerequisiteResult.errors.map((error) => (
                    <div key={error} className="flex items-start gap-2">
                      <XCircle className="mt-0.5 size-3 flex-shrink-0 text-red-200" />
                      <span>{error}</span>
                    </div>
                  ))}
                  {prerequisiteResult.warnings.length > 0 && (
                    <div className="mt-3 border-t border-red-400/30 pt-3">
                      {prerequisiteResult.warnings.map((warning) => (
                        <div key={warning} className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 size-3 flex-shrink-0 text-amber-200" />
                          <span>{warning}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </>
  );
}

function TenantValidationStatus({
  prerequisiteStatus,
  prerequisiteResult,
  validatedAt,
}: {
  prerequisiteStatus: PrerequisiteCheckStatus;
  prerequisiteResult: PrerequisiteCheckResult | null;
  validatedAt: string | null;
}): React.JSX.Element {
  return (
    <div className="rounded-2xl border border-border/80 bg-background/60 px-4 py-3 text-sm">
      <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
        Validation status
      </p>
      <p className="mt-2 font-medium">
        {prerequisiteStatus === "checking"
          ? "Running checks"
          : prerequisiteResult?.isValid
            ? "Ready to continue"
            : "Action required"}
      </p>
      {validatedAt && (
        <p className="mt-1 text-xs text-muted-foreground">
          Last checked at {validatedAt} UTC
        </p>
      )}
    </div>
  );
}

export function TenantConfig(): React.JSX.Element {
  const {
    state,
    setTenantConfig,
    setPrerequisiteResult: setWizardPrerequisiteResult,
    nextStep,
  } = useWizardState();
  const activeAccount = useActiveAccount();
  const userLocale = useSyncExternalStore(subscribeToUserLocale, getUserLocale, getServerLocale);

  const prerequisiteResult = state.prerequisiteResult ?? null;
  const tenantId = activeAccount?.tenantId ?? "";
  const homeAccountId = activeAccount?.homeAccountId ?? "";
  const operatorUsername = activeAccount?.username;
  const tenantName = prerequisiteResult?.organization?.displayName || "";

  const { isLoading, prerequisiteStatus, validationTrace, recheck } = useTenantPrerequisites({
    tenantId,
    homeAccountId,
    cachedResult: state.prerequisiteResult,
    onResult: setWizardPrerequisiteResult,
  });

  async function handleRecheck(): Promise<void> {
    if (!activeAccount) return;
    await recheck();
  }

  function handleContinue(): void {
    if (!activeAccount || prerequisiteStatus === "checking" || prerequisiteResult?.isValid !== true) {
      return;
    }

    setTenantConfig({
      tenantId,
      homeAccountId,
      ...(tenantName ? { tenantName } : {}),
      cloudEnvironment: "global",
    });
    nextStep();
  }

  const isValid = Boolean(
    activeAccount && tenantId && prerequisiteStatus !== "checking" && prerequisiteResult?.isValid === true
  );
  const validatedAt = useMemo(() => {
    if (!prerequisiteResult?.timestamp || !userLocale) {
      return null;
    }

    return new Intl.DateTimeFormat(userLocale, {
      hour: "2-digit",
      hour12: false,
      minute: "2-digit",
      timeZone: "UTC",
    }).format(new Date(prerequisiteResult.timestamp));
  }, [prerequisiteResult?.timestamp, userLocale]);
  const healthCheckContext = { prerequisiteResult, validationTrace };
  const healthChecks = [
    getOrganizationCheck(healthCheckContext),
    getIntuneLicenseCheck(healthCheckContext),
    getConditionalAccessCheck(healthCheckContext),
    getDriverUpdatesCheck(healthCheckContext),
  ];

  return (
    <Card className="data-card rounded-2xl border bg-card/90 backdrop-blur">
      <CardHeader>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-[11px] font-mono uppercase tracking-[0.28em] text-hydrate">
              Readiness Gate
            </p>
            <CardTitle className="mt-2">Tenant Configuration</CardTitle>
            <CardDescription className="mt-2">
              Validate your Microsoft Intune tenant before anything mutates the environment.
            </CardDescription>
          </div>

          <TenantValidationStatus
            prerequisiteStatus={prerequisiteStatus}
            prerequisiteResult={prerequisiteResult}
            validatedAt={validatedAt}
          />
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Organization
            </p>
            <p className="mt-3 text-base font-semibold">
              <SensitiveData
                value={isLoading ? undefined : tenantName}
                fallback={isLoading ? "Resolving tenant..." : "Unknown organization"}
              />
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              This run stays scoped to the currently signed-in tenant.
            </p>
          </div>

          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Tenant ID
            </p>
            <p className="mt-3 break-all text-sm font-medium">
              <SensitiveData value={tenantId} fallback="Not signed in" />
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Use sign out if you need to pivot to another tenant.
            </p>
          </div>

          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Cloud environment
            </p>
            <p className="mt-3 text-base font-semibold">
              {CLOUD_ENVIRONMENT_LABEL}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              The web app does not support sovereign clouds (GCC High, DoD, or China 21Vianet).
              For these clouds,{" "}
              <a
                href={POWERSHELL_MODULE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-hydrate underline-offset-4 hover:underline"
              >
                use the IntuneHydrationKit PowerShell module on GitHub{" "}
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              .
            </p>
          </div>

          <div className="min-w-0 rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Operator
            </p>
            <SensitiveData
              value={operatorUsername}
              fallback="Not signed in"
              className="mt-3 block max-w-full break-all text-sm font-semibold leading-6"
            />
            <p className="mt-1 text-sm text-muted-foreground">
              Delegated permissions are evaluated through the active user session.
            </p>
          </div>
        </div>

        <PrerequisiteTrace
          items={healthChecks}
          isChecking={prerequisiteStatus === "checking"}
          onRecheck={handleRecheck}
        />

        <TenantValidationNotices
          hasAccount={activeAccount !== null}
          prerequisiteStatus={prerequisiteStatus}
          prerequisiteResult={prerequisiteResult}
        />

        <div className="pt-4">
          <Button onClick={handleContinue} disabled={!isValid} className="w-full">
            Use Tenant Configuration
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
