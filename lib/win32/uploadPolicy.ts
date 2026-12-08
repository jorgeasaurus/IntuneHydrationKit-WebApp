import moduleContract from "@/templates/generated/moduleContract.json";

/**
 * Retry policy for the Win32 content upload. The IntuneHydrationKit module owns the values
 * (`win32Upload` in its catalog manifest). `npm run sync:templates` copies them into
 * templates/generated/moduleContract.json, and `npm run check:templates` makes sure that they agree.
 */
export interface Win32UploadPolicy {
  /** An upload state that ends with one of these suffixes (case-sensitive) is terminal. */
  terminalStateSuffixes: readonly string[];
  /** Retries of one Azure PUT on the same URL after 403 AuthenticationFailed. */
  sameUrlAuthRetries: number;
  sameUrlAuthRetryDelayMs: number;
  /** Content versions that one app create tries before it fails. Each version gets one renewUpload. */
  contentAttempts: number;
  /** Text of the Graph 400 that refuses renewUpload. Matched without case. */
  renewalRefusedMessage: string;
}

export const WIN32_UPLOAD_POLICY: Win32UploadPolicy = moduleContract.win32Upload;

/** True when Intune reports a state that the upload cannot leave, for example `commitFileFailed`. */
export function isTerminalUploadState(uploadState: string | undefined): boolean {
  return uploadState !== undefined && WIN32_UPLOAD_POLICY.terminalStateSuffixes.some((suffix) => uploadState.endsWith(suffix));
}

/** True for the Graph 400 that refuses renewUpload until the file state is a success state. */
export function isRenewalRefusedError(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
  return (
    status === 400 &&
    typeof message === "string" &&
    message.toLowerCase().includes(WIN32_UPLOAD_POLICY.renewalRefusedMessage.toLowerCase())
  );
}
