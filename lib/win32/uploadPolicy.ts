import moduleContract from "@/templates/generated/moduleContract.json";

/**
 * Retry and renewal policy for the Win32 content upload. The IntuneHydrationKit module owns the values
 * (`win32Upload` in its catalog manifest). `npm run sync:templates` copies them into
 * templates/generated/moduleContract.json, and `npm run check:templates` makes sure that they agree.
 */
export interface Win32UploadPolicy {
  /** An upload state that ends with one of these suffixes (case-sensitive) is terminal. */
  terminalStateSuffixes: readonly string[];
  /** The only terminal state after renewUpload that starts a new renewal attempt. */
  retryableRenewalState: string;
  /** Retries of one Azure PUT on the same URL after 403 AuthenticationFailed. */
  sameUrlAuthRetries: number;
  sameUrlAuthRetryDelayMs: number;
  /** renewUpload requests in one renewal cycle. */
  renewalAttempts: number;
  /** Delay before renewal attempt 2, 3, and so on. */
  renewalBackoffMs: readonly number[];
  /** Maximum time to wait for the file to leave the state that it had before renewUpload. */
  renewalSettleMs: number;
  /** Successful renewals for one file upload. */
  renewalCyclesPerFile: number;
}

export const WIN32_UPLOAD_POLICY: Win32UploadPolicy = moduleContract.win32Upload;

/** True when Intune reports a state that the upload cannot leave, for example `commitFileFailed`. */
export function isTerminalUploadState(uploadState: string | undefined): boolean {
  return uploadState !== undefined && WIN32_UPLOAD_POLICY.terminalStateSuffixes.some((suffix) => uploadState.endsWith(suffix));
}
