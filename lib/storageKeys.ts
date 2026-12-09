export const APP_SETTINGS_STORAGE_KEY = "app-settings:v1";

export const EXECUTION_RECORD_STORAGE_KEY = "hydration-execution:v1";

/** Saved scope profiles. Device presets without tenant data. Sign-out does not clear them. */
export const SCOPE_PROFILES_STORAGE_KEY = "scope-profiles:v1";

/** Past run summaries for the signed-in account and tenant. Sign-out clears them. */
export const RUN_HISTORY_STORAGE_KEY = "run-history:v1";

/**
 * Run ID of a finished run that history could not store (storage blocked or full), so a
 * restored dashboard can try again. The ID can contain the tenant ID. Sign-out clears it.
 */
export const RUN_HISTORY_PENDING_STORAGE_KEY = "run-history-pending:v1";

/** Recent Win32 app creation hints scoped by tenantId. Sign-out clears them. */
export const RECENT_WIN32_APPS_STORAGE_KEY = "recent-win32-apps:v1";

/** One-shot notice shown after inactivity sign-out redirects back to the home page. */
export const INACTIVITY_SIGN_OUT_NOTICE_KEY = "auth-inactivity-sign-out:v1";

/**
 * Every sessionStorage key that holds tenant-scoped data.
 * Sign-out clears every key in this list to prevent cross-tenant leakage.
 */
export const TENANT_SESSION_STORAGE_KEYS = [
  EXECUTION_RECORD_STORAGE_KEY,
  RUN_HISTORY_STORAGE_KEY,
  RUN_HISTORY_PENDING_STORAGE_KEY,
  RECENT_WIN32_APPS_STORAGE_KEY,
] as const;
