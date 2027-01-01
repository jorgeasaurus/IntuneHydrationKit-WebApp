"use client";

import { useEffect, useRef, useState } from "react";
import { createGraphClient } from "@/lib/graph/client";
import type { ConflictReport } from "@/lib/hydration/conflicts";
import {
  runConflictCheck,
  type ConflictCheckSelection,
} from "@/lib/hydration/drift/scan";
import type { TenantConfig } from "@/types/hydration";

export interface UseConflictCheckOptions {
  tenantConfig?: TenantConfig | undefined;
  selection: ConflictCheckSelection;
  onReportChange?: ((report: ConflictReport | null) => void) | undefined;
}

export interface UseConflictCheckResult {
  report: ConflictReport | undefined;
  progress: string | undefined;
  error: string | undefined;
  running: boolean;
  check: () => Promise<void>;
  cancel: () => void;
}

/**
 * Run a read-only existing-objects check against the selected tenant and scope.
 */
export function useConflictCheck({
  tenantConfig,
  selection,
  onReportChange,
}: UseConflictCheckOptions): UseConflictCheckResult {
  const [report, setReport] = useState<ConflictReport>();
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string>();
  const cancelled = useRef(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cancelled.current = true;
    };
  }, []);

  async function check(): Promise<void> {
    if (!tenantConfig?.tenantId || !tenantConfig.homeAccountId) return;
    cancelled.current = false;
    setError(undefined);
    setReport(undefined);
    onReportChange?.(null);
    setProgress("Starting the check...");
    try {
      const client = createGraphClient({
        tenantId: tenantConfig.tenantId,
        homeAccountId: tenantConfig.homeAccountId,
      });
      const result = await runConflictCheck(client, tenantConfig.tenantId, selection, {
        shouldCancel: () => cancelled.current,
        onProgress: (message) => {
          if (active.current) setProgress(message);
        },
      });
      if (!active.current) return;
      setReport(result);
      onReportChange?.(result);
    } catch {
      if (!active.current) return;
      setError(
        cancelled.current
          ? "The check was cancelled. No result is shown."
          : "The existing objects could not be read. Check your connection and sign-in, then try again.",
      );
    } finally {
      if (active.current) setProgress(undefined);
    }
  }

  function cancel(): void {
    cancelled.current = true;
  }

  return {
    report,
    progress,
    error,
    running: progress !== undefined,
    check,
    cancel,
  };
}
