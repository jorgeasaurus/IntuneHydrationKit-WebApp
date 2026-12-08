import moduleContract from "@/templates/generated/moduleContract.json";

/**
 * Retry policy for the Win32 content upload. The IntuneHydrationKit module owns the values
 * (`win32Upload` in its catalog manifest). `npm run sync:templates` copies them into
 * templates/generated/moduleContract.json, and `npm run check:templates` makes sure that they agree.
 */
export interface Win32UploadPolicy {
  /** An upload state that ends with one of these suffixes (case-sensitive) is terminal. */
  terminalStateSuffixes: readonly string[];
  /** Waits before each retry of one Azure PUT on the same URL after 403 AuthenticationFailed. The length is the retry count. */
  sameUrlAuthRetryDelaysMs: readonly number[];
  /** Apps that one create tries. A failed upload deletes the app, waits until it is gone, and creates a new app. */
  appAttempts: number;
  /** Waits before each check that a deleted app is gone. The new app is not created when it is still there after the last one. */
  appRemovalWaitDelaysMs: readonly number[];
  /** Text of the Graph 400 that refuses renewUpload. Matched without case. */
  renewalRefusedMessage: string;
  /** Text of the Graph 400 that refuses a second content version before the first one is committed. Matched without case. */
  contentNotCommittedMessage: string;
}

export const WIN32_UPLOAD_POLICY: Win32UploadPolicy = moduleContract.win32Upload;

/** True when Intune reports a state that the upload cannot leave, for example `commitFileFailed`. */
export function isTerminalUploadState(uploadState: string | undefined): boolean {
  return uploadState !== undefined && WIN32_UPLOAD_POLICY.terminalStateSuffixes.some((suffix) => uploadState.endsWith(suffix));
}

/** A Graph 400 that refuses an upload step and that the same request would get again. */
export type Win32UploadRefusal = "renewalRefused" | "contentNotCommitted";

/** Which Graph 400 refused the upload step, or null for any other error. */
export function classifyWin32UploadRefusal(error: unknown): Win32UploadRefusal | null {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
  if (status !== 400 || typeof message !== "string") return null;
  const lower = message.toLowerCase();
  if (lower.includes(WIN32_UPLOAD_POLICY.renewalRefusedMessage.toLowerCase())) return "renewalRefused";
  if (lower.includes(WIN32_UPLOAD_POLICY.contentNotCommittedMessage.toLowerCase())) return "contentNotCommitted";
  return null;
}
