"use client";

import { useEffect, useRef, useState } from "react";
import { createGraphClient } from "@/lib/graph/client";
import { runDriftScan, type DriftReport } from "@/lib/hydration/drift/scan";

export interface DriftScanAccount {
  tenantId: string;
  homeAccountId: string;
}

export interface UseDriftScanResult {
  report: DriftReport | undefined;
  progress: string | undefined;
  error: string | undefined;
  running: boolean;
  scan: () => Promise<void>;
  cancel: () => void;
}

/**
 * Run a read-only drift scan comparing the signed-in tenant against bundled templates.
 */
export function useDriftScan(account: DriftScanAccount | null): UseDriftScanResult {
  const [report, setReport] = useState<DriftReport>();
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

  async function scan(): Promise<void> {
    if (!account) return;
    cancelled.current = false;
    setError(undefined);
    setReport(undefined);
    setProgress("Starting the scan...");
    try {
      const client = createGraphClient({
        tenantId: account.tenantId,
        homeAccountId: account.homeAccountId,
      });
      const result = await runDriftScan(client, account.tenantId, {
        shouldCancel: () => cancelled.current,
        onProgress: (message) => {
          if (active.current) setProgress(message);
        },
      });
      if (active.current) setReport(result);
    } catch {
      if (!active.current) return;
      setError(
        cancelled.current
          ? "The scan was cancelled. No result is shown."
          : "The tenant could not be read. Check your connection and sign-in, then try again.",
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
    scan,
    cancel,
  };
}
