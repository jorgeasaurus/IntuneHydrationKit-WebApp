/** Return true when a browser Storage write fails because the storage quota is full. */
export function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, code } = error as { name?: string; code?: number };
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014
  );
}

/**
 * Explicitly acknowledge an expected failure from an optional browser API
 * (such as blocked/full storage, Wake Lock refusal, or mobile Notification restrictions)
 * where continuing without the enhancement is the intended fallback.
 */
export function handleOptionalBrowserApiError(operation: string, error: unknown): void {
  if (process.env.NODE_ENV === "development") {
    console.debug(`[OptionalBrowserAPI] ${operation} unavailable:`, error);
  }
}
