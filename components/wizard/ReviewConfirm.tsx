"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useWizardState } from "@/hooks/useWizardState";
import type { WizardState } from "@/types/hydration";
import { clearExecutionRecord } from "@/lib/hydration/executionRecord";
import {
  getExecutionState,
  isActiveExecutionPhase,
  resetExecutionSession,
  subscribeExecutionState,
} from "@/lib/hydration/executionStateStore";
import { SensitiveData } from "@/components/SensitiveData";
import { BaselineChangeReview } from "@/components/wizard/BaselineChangeReview";
import { ExecutionApprovalCard } from "@/components/wizard/ExecutionApprovalCard";
import { ExistingObjectsReview } from "@/components/wizard/ConflictSummary";
import { AutopilotBrandingReview } from "@/components/wizard/AutopilotBrandingReview";
import { WinGetVersionsReview } from "@/components/wizard/WinGetVersionsReview";
import {
  INITIAL_EXISTING_OBJECTS_STATE,
  getUpdateExisting,
  isStartBlockedByUpdateChoice,
  type ExistingObjectsState,
} from "@/lib/hydration/updateChoice";
import { TEMPLATE_METADATA } from "@/templates";
import { getEstimatedTaskCount, getEstimatedCategoryCount } from "@/lib/hydration/taskQueue";
import { AlertTriangle, CheckCircle2, Eye, ShieldAlert, Sparkles } from "lucide-react";

const CLOUD_ENVIRONMENT_LABELS = {
  global: "Global (Commercial)",
} as const;

function getModeLabel(operationMode: "create" | "delete" | undefined, isPreview: boolean): string {
  const baseLabel = operationMode === "delete" ? "Delete" : "Create";

  if (isPreview) {
    return `${baseLabel} (Preview)`;
  }

  return baseLabel;
}

function getActionButtonText(operationMode: "create" | "delete" | undefined, isPreview: boolean): string {
  if (isPreview) {
    return operationMode === "delete" ? "Preview Delete" : "Preview Create";
  }

  return operationMode === "delete" ? "Start Deletion" : "Start Hydration";
}

function getOutcomeSummary(operationMode: "create" | "delete" | undefined, isPreview: boolean): string {
  if (isPreview) {
    return `Read-only preview of ${operationMode === "delete" ? "eligible deletions" : "new objects"}.`;
  }

  if (operationMode === "delete") {
    return "Deletes hydration-tagged objects that still qualify for removal.";
  }

  return "Creates missing objects and skips matches.";
}

function ReadinessNotices({
  result,
}: {
  result: ReturnType<typeof useWizardState>["state"]["prerequisiteResult"];
}): React.JSX.Element {
  return (
    <>
      {result && (result.warnings.length > 0 || result.errors.length > 0) && (
        <Alert className="border-blue-500/30 bg-blue-500/10">
          {result.errors.length > 0 ? (
            <AlertTriangle className="size-4" />
          ) : (
            <Eye className="size-4" />
          )}
          <AlertTitle>Readiness notices</AlertTitle>
          <AlertDescription className="space-y-2">
            {result.errors.map((error) => (
              <p key={`error-${error}`}>{error}</p>
            ))}
            {result.warnings.map((warning) => (
              <p key={`warning-${warning}`}>{warning}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function ActiveExecutionNotice({
  active,
  visible,
}: {
  active: boolean;
  visible: boolean;
}): React.JSX.Element {
  return (
    <>
      {active && (
        <Alert role="status" aria-live="polite">
          <AlertTitle>
            {visible
              ? "A hydration run is active"
              : "The previous run is stopping"}
          </AlertTitle>
          <AlertDescription>
            {visible
              ? "Return to the dashboard to monitor or cancel the current run."
              : "Wait for the current request to finish before you start another run."}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function isStartDisabled(
  state: WizardState,
  existing: ExistingObjectsState,
  hasActiveExecution: boolean,
  acknowledged: boolean
): boolean {
  return hasActiveExecution || (!acknowledged && !state.isPreview) || isStartBlockedByUpdateChoice(state, existing);
}

export function ReviewConfirm(): React.JSX.Element {
  const { state, setConfirmed, setUpdateExisting, previousStep } = useWizardState();
  const [acknowledged, setAcknowledged] = useState(false);
  // The conflict choice starts at "skip" each time the review step opens. It is not part of a saved selection.
  const [existingObjects, setExistingObjects] = useState<ExistingObjectsState>(INITIAL_EXISTING_OBJECTS_STATE);
  const router = useRouter();
  const executionState = useSyncExternalStore(subscribeExecutionState, getExecutionState, getExecutionState);
  const hasActiveExecution = isActiveExecutionPhase(executionState.phase);
  const hasVisibleActiveExecution = hasActiveExecution && executionState.configuration !== null;

  function handleStart(): void {
    if (hasActiveExecution) return;
    resetExecutionSession();
    clearExecutionRecord(sessionStorage);
    setUpdateExisting(getUpdateExisting(state, existingObjects));
    setConfirmed(true);
    router.push("/dashboard");
  }

  const estimatedObjects = getEstimatedTaskCount(state.selectedTargets, state.categorySelections);
  const showConditionalAccessReminder =
    state.operationMode === "create" && state.selectedTargets.includes("conditionalAccess");
  const showCloudPkiReminder =
    state.operationMode === "create" && state.selectedTargets.includes("cloudPki");

  return (
    <Card className="data-card rounded-2xl border bg-card/90 backdrop-blur">
      <CardHeader>
        <p className="text-[11px] font-mono uppercase tracking-[0.28em] text-hydrate">Final Briefing</p>
        <CardTitle>Review & Confirm</CardTitle>
        <CardDescription>Review scope, safety rails, and impact before the run starts.</CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {state.selectedTargets.includes("baseline") && state.operationMode === "create" && (
          <BaselineChangeReview tenantConfig={state.tenantConfig} selection={state.categorySelections?.baseline ?? state.baselineSelection} />
        )}
        <ExistingObjectsReview state={state} value={existingObjects} onChange={setExistingObjects} />
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Operation</p>
            <p className="mt-2 text-lg font-semibold">{getModeLabel(state.operationMode, state.isPreview)}</p>
          </div>
          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Categories</p>
            <p className="mt-2 text-lg font-semibold">{state.selectedTargets.length}</p>
          </div>
          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Estimated objects</p>
            <p className="mt-2 text-lg font-semibold">{estimatedObjects}</p>
          </div>
          <div className="rounded-2xl border border-border/80 bg-background/60 p-4">
            <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Readiness</p>
            <p className="mt-2 text-lg font-semibold">
              {state.prerequisiteResult?.isValid ? "Validated" : "Review warnings"}
            </p>
          </div>
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,0.9fr)]">
          <div className="space-y-6">
            <div className="rounded-2xl border border-border/80 bg-background/60 p-5">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-hydrate" />
                <p className="text-sm font-semibold">Execution brief</p>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Tenant</p>
                  <p className="mt-2 text-sm font-medium">
                    <SensitiveData value={state.tenantConfig?.tenantName} fallback="Not set" />
                  </p>
                  <p className="mt-1 break-all text-sm text-muted-foreground">
                    <SensitiveData value={state.tenantConfig?.tenantId} fallback="Not set" />
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
                    Cloud environment
                  </p>
                  <p className="mt-2 text-sm font-medium">
                    {state.tenantConfig ? CLOUD_ENVIRONMENT_LABELS[state.tenantConfig.cloudEnvironment] : "Not set"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">
                    Execution mode
                  </p>
                  <p className="mt-2 text-sm font-medium">{getModeLabel(state.operationMode, state.isPreview)}</p>
                </div>
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-muted-foreground">Outcome</p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {getOutcomeSummary(state.operationMode, state.isPreview)}
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-border/80 bg-background/60 p-5">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="size-4 text-hydrate" />
                <p className="text-sm font-semibold">Selected targets</p>
              </div>

              <div className="mt-4 space-y-3">
                {state.selectedTargets.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No targets selected</p>
                ) : (
                  state.selectedTargets.map((target) => {
                    const meta = TEMPLATE_METADATA[target as keyof typeof TEMPLATE_METADATA];
                    const count = getEstimatedCategoryCount(target, state.categorySelections);

                    return (
                      <div
                        key={target}
                        className="flex items-center justify-between rounded-xl border border-border/80 bg-card/70 px-4 py-3"
                      >
                        <div>
                          <p className="font-medium">{meta?.displayName || target}</p>
                          <p className="text-sm text-muted-foreground">Included in this run</p>
                        </div>
                        <div className="rounded-full border border-border/80 bg-background/70 px-3 py-1 text-sm font-medium">
                          {count} items
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-4 flex items-center justify-between rounded-xl border border-hydrate/30 bg-hydrate/10 px-4 py-3">
                <p className="font-semibold">Estimated total impact</p>
                <p className="text-lg font-bold">{estimatedObjects} objects</p>
              </div>
            </div>
            <AutopilotBrandingReview state={state} />
            <WinGetVersionsReview state={state} />
          </div>

          <div className="space-y-6">
            <div className="rounded-2xl border border-border/80 bg-background/60 p-5">
              <div className="flex items-center gap-2">
                <ShieldAlert className="size-4 text-hydrate" />
                <p className="text-sm font-semibold">Safety rails</p>
              </div>

              <div className="mt-4 space-y-3 text-sm text-muted-foreground">
                <div className="rounded-xl border border-border/80 bg-card/70 p-4">
                  {state.operationMode === "create"
                    ? "Create mode skips matching objects instead of blindly overwriting them."
                    : "Delete mode only removes objects carrying the Intune Hydration Kit marker."}
                </div>
                <div className="rounded-xl border border-border/80 bg-card/70 p-4">
                  {state.isPreview
                    ? "Preview mode issues read-only checks and never sends Graph mutations."
                    : "Live mode will begin immediately after acknowledgement; completed actions are not rolled back on cancel."}
                </div>
                <div className="rounded-xl border border-border/80 bg-card/70 p-4">
                  Conditional Access policies must be disabled before deletion. Review them manually after create runs.
                </div>
              </div>
            </div>

            {showConditionalAccessReminder && (
              <Alert className="border-amber-500/60 bg-card/95 text-card-foreground shadow-lg shadow-slate-950/15 [&>svg]:text-amber-400">
                <AlertTriangle className="size-4" />
                <AlertTitle>Conditional Access reminder</AlertTitle>
                <AlertDescription>
                  The run can create Conditional Access templates, but you should review and enable those policies
                  manually after verification.
                </AlertDescription>
              </Alert>
            )}

            {showCloudPkiReminder && (
              <Alert className="border-amber-500/60 bg-card/95 text-card-foreground shadow-lg shadow-slate-950/15 [&>svg]:text-amber-400">
                <AlertTriangle className="size-4" />
                <AlertTitle>Cloud PKI certification authority notice</AlertTitle>
                <AlertDescription>
                  On a licensed tenant, Cloud PKI creates root and issuing certification authorities that require
                  manual revocation in the Intune admin center (Tenant administration &gt; Cloud PKI) before they can
                  be deleted. Delete mode never pauses or revokes CAs.
                </AlertDescription>
              </Alert>
            )}

            <ReadinessNotices result={state.prerequisiteResult} />
          </div>
        </div>

        <ExecutionApprovalCard
          isPreview={state.isPreview}
          operationMode={state.operationMode}
          estimatedObjects={estimatedObjects}
          approved={acknowledged}
          onApprovedChange={setAcknowledged}
        />

        <ActiveExecutionNotice
          active={hasActiveExecution}
          visible={hasVisibleActiveExecution}
        />

        <div className="flex gap-4">
          <Button variant="outline" onClick={previousStep} className="flex-1">
            Back
          </Button>
          <Button
            onClick={handleStart}
            disabled={isStartDisabled(state, existingObjects, hasActiveExecution, acknowledged)}
            className="flex-1"
          >
            {getActionButtonText(state.operationMode, state.isPreview)}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
