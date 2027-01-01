"use client";

import { useEffect, useRef, useState } from "react";
import { createGraphClient } from "@/lib/graph/client";
import {
  readBaselineChanges,
  type BaselineChangeItem,
} from "@/lib/hydration/baselineChangeReview";
import type { BaselineSelection, TenantConfig } from "@/types/hydration";

export interface UseBaselineChangeReviewResult {
  items: BaselineChangeItem[] | undefined;
  isChecking: boolean;
  error: string | undefined;
  checkChanges: () => Promise<void>;
}

/**
 * Read selected baseline names before a run, scoped to the current tenant and selection.
 */
export function useBaselineChangeReview(
  tenantConfig: TenantConfig | undefined,
  selection: BaselineSelection | undefined,
): UseBaselineChangeReviewResult {
  const scope = JSON.stringify([tenantConfig?.tenantId, tenantConfig?.homeAccountId, selection]);
  const currentScope = useRef(scope);
  const requestId = useRef(0);
  const [result, setResult] = useState<{ scope: string; items: BaselineChangeItem[] }>();
  const [pendingScope, setPendingScope] = useState<string>();
  const [errorState, setErrorState] = useState<{ scope: string; message: string }>();

  useEffect(() => {
    currentScope.current = scope;
    requestId.current += 1;
    return () => {
      requestId.current += 1;
    };
  }, [scope]);

  async function checkChanges(): Promise<void> {
    if (!tenantConfig?.tenantId || !tenantConfig.homeAccountId) return;
    const request = ++requestId.current;
    setPendingScope(scope);
    setErrorState(undefined);
    try {
      const client = createGraphClient({
        tenantId: tenantConfig.tenantId,
        homeAccountId: tenantConfig.homeAccountId,
      });
      const items = await readBaselineChanges(client, selection);
      if (request === requestId.current && currentScope.current === scope) {
        setResult({ scope, items });
      }
    } catch {
      if (request === requestId.current && currentScope.current === scope) {
        setErrorState({
          scope,
          message:
            "The baseline inventory could not be read. Check your connection and sign-in, then try again.",
        });
      }
    } finally {
      if (request === requestId.current) setPendingScope(undefined);
    }
  }

  return {
    items: result?.scope === scope ? result.items : undefined,
    isChecking: pendingScope === scope,
    error: errorState?.scope === scope ? errorState.message : undefined,
    checkChanges,
  };
}
