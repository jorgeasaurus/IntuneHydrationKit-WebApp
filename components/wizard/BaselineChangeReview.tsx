"use client";

import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useBaselineChangeReview } from "@/hooks/useBaselineChangeReview";
import type { BaselineChangeItem } from "@/lib/hydration/baselineChangeReview";
import type { BaselineSelection, TenantConfig } from "@/types/hydration";

interface BaselineChangeReviewProps {
  tenantConfig?: TenantConfig | undefined;
  selection?: BaselineSelection | undefined;
}

function BaselineChangeList({ items }: { items: BaselineChangeItem[] }): React.JSX.Element {
  const newCount = items.filter((item) => item.status === "new").length;
  const existingCount = items.filter((item) => item.status === "existing").length;
  const unavailableCount = items.filter((item) => item.status === "unavailable").length;
  const olderCount = items.reduce((count, item) => count + item.olderVersions.length, 0);
  return (
    <div className="space-y-3 text-sm">
      <p>{newCount} new; {existingCount} existing; {olderCount} older versions; {unavailableCount} not checked.</p>
      <p className="text-slate-300">This is a name inventory. Settings are checked for existing policies during the run. Older versions remain in the tenant. No policies are deleted or updated.</p>
      <details>
        <summary className="cursor-pointer">View policy changes</summary>
        <ul className="mt-3 max-h-80 space-y-3 overflow-y-auto">
          {items.map((item) => (
            <li key={item.path}>
              <p className="font-medium">{item.name}</p>
              <p>{item.status === "new" ? "New policy" : item.status === "existing" ? `Existing policy (${item.matchType} name match)` : "Could not check this policy"}</p>
              {item.matched && <p className="break-all text-slate-300">Matched: {item.matched.name ?? item.matched.displayName} ({item.matched.id})</p>}
              {item.olderVersions.map((older) => <p key={older.id} className="text-slate-300">Older version retained: {older.name ?? older.displayName} ({older.id})</p>)}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** Check selected baseline names before a run, scoped to the current tenant and selection. */
function BaselineChangeReviewSession({ tenantConfig, selection }: BaselineChangeReviewProps): React.JSX.Element {
  const { items, isChecking, error, checkChanges } = useBaselineChangeReview(tenantConfig, selection);

  return (
    <section className="space-y-3 rounded-2xl border border-white/15 bg-slate-950/70 p-5 text-slate-100" aria-label="Baseline change review">
      <h3 className="font-semibold">Baseline changes</h3>
      <p className="text-sm text-slate-300">Read the selected tenant to see new policies, existing name matches, and older policy versions before this run.</p>
      <Button variant="outline" className="border-white/20 bg-white/5 text-slate-100 hover:bg-white/10 hover:text-white" onClick={checkChanges} disabled={!tenantConfig?.homeAccountId || isChecking}>
        {isChecking ? "Checking baseline changes…" : "Check baseline changes"}
      </Button>
      {error && <Alert role="alert" className="border-amber-400/40 bg-slate-950/80 text-slate-100"><AlertTitle>Check incomplete</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {items && <BaselineChangeList items={items} />}
    </section>
  );
}

/** Reset the review whenever its tenant, account, or selected policy scope changes. */
export function BaselineChangeReview(props: BaselineChangeReviewProps): React.JSX.Element {
  const scope = JSON.stringify([props.tenantConfig?.tenantId, props.tenantConfig?.homeAccountId, props.selection]);
  return <BaselineChangeReviewSession key={scope} {...props} />;
}
