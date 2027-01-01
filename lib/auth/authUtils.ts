import {
  AccountInfo,
  InteractionRequiredAuthError,
  BrowserAuthError,
  BrowserAuthErrorCodes,
} from "@azure/msal-browser";
import {
  msalInstance,
  loginRequest,
  getAuthorityUrl,
  initializeMsal,
} from "./msalConfig";
import { markLeavingForSignOut, notifySignOut } from "./sessionEvents";
import { ensureNativeWindowOpen } from "./windowOpen";
import {
  INACTIVITY_SIGN_OUT_NOTICE_KEY,
  TENANT_SESSION_STORAGE_KEYS,
} from "@/lib/storageKeys";
import { handleOptionalBrowserApiError } from "@/lib/utils/errors";

/**
 * Get the active account from MSAL.
 * Honors the account marked active by signIn (msalInstance.setActiveAccount),
 * falling back to the first cached account when none is marked.
 */
export function getActiveAccount(): AccountInfo | null {
  return msalInstance.getActiveAccount() ?? msalInstance.getAllAccounts()[0] ?? null;
}

/** Require the active account to match the account confirmed in the wizard. */
export function assertActiveAccountMatches(
  tenantId: string,
  homeAccountId: string
): AccountInfo {
  const account = getActiveAccount();
  if (!account || account.tenantId !== tenantId || account.homeAccountId !== homeAccountId) {
    throw new AuthSessionExpiredError(
      "The active account changed. Return to tenant configuration and confirm the active account before continuing."
    );
  }
  return account;
}

/**
 * Acquire an access token silently.
 * When silent acquisition needs user interaction, try one popup for the active account.
 * Browsers block popups that do not start from a user gesture, so code that runs without a
 * gesture (for example the execution engine) gets an InteractionRequiredError. The caller must
 * stop sending requests and ask the user to sign in again.
 */
export async function getAccessToken(extraScopes?: readonly string[]): Promise<string> {
  const account = getActiveAccount();

  if (!account) {
    throw new AuthSessionExpiredError();
  }

  const authority = getAuthorityUrl(account.tenantId);
  const tokenRequest = extraScopes?.length
    ? { ...loginRequest, scopes: [...new Set([...loginRequest.scopes, ...extraScopes])] }
    : loginRequest;

  try {
    const response = await msalInstance.acquireTokenSilent({
      ...tokenRequest,
      account,
      authority,
    });
    return response.accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError || error instanceof BrowserAuthError) {
      try {
        ensureNativeWindowOpen();
        const response = await msalInstance.acquireTokenPopup({
          ...tokenRequest,
          account,
          loginHint: account.username,
          authority,
        });
        return response.accessToken;
      } catch (popupError) {
        throw new InteractionRequiredError(undefined, { cause: popupError });
      }
    }
    throw error;
  }
}

/**
 * Custom error class for auth session issues - allows callers to detect and show sign-in UI
 */
export class AuthSessionExpiredError extends Error {
  /** Prevent request retries when the active authentication session is invalid. */
  readonly status = 401;

  constructor(message = "No active account found. Please sign in.", options?: ErrorOptions) {
    super(message, options);
    this.name = "AuthSessionExpiredError";
  }
}

/**
 * The access token expired and MSAL cannot renew it without user interaction.
 * Every later request fails the same way, so callers must not continue task by task.
 * An active run must pause and prompt the user to sign in again.
 */
export class InteractionRequiredError extends AuthSessionExpiredError {
  constructor(
    message = "Your sign-in session expired. Sign in again to continue.",
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "InteractionRequiredError";
  }
}

/**
 * Sign in the user (global/commercial cloud only).
 * Call only from a user click: each call cancels a sign-in popup that is still pending.
 */
export async function signIn(): Promise<AccountInfo> {
  // Public pages render before MSAL finishes startup, so wait for initialization here.
  await initializeMsal();
  const authority = getAuthorityUrl("common");
  ensureNativeWindowOpen();

  const response = await msalInstance.loginPopup({
    ...loginRequest,
    authority,
    // MSAL detects a closed popup only after its popup timeout (msalConfig). Without this,
    // a new click in that time fails with interaction_in_progress.
    overrideInteractionInProgress: true,
  });

  if (response.account) {
    msalInstance.setActiveAccount(response.account);
    return response.account;
  }
  throw new Error("Sign in failed: No account returned");
}

/**
 * True when a newer signIn call cancelled this one. The newer popup is still open,
 * so the caller must not show a sign-in error.
 */
export function isSignInReplaced(error: unknown): boolean {
  return (
    error instanceof BrowserAuthError &&
    error.errorCode === BrowserAuthErrorCodes.interactionInProgressCancelled
  );
}

/**
 * Clear all app data from sessionStorage (tenant results, run history, and template caches) and
 * in-memory session state. Prevents cross-tenant/cross-user data leakage on shared browsers.
 * App settings and scope profiles in localStorage are device preferences without tenant data,
 * so they stay.
 */
function clearSessionData(): void {
  if (typeof window === "undefined") return;

  for (const key of TENANT_SESSION_STORAGE_KEYS) {
    try {
      sessionStorage.removeItem(key);
    } catch (error) {
      // Blocked storage holds no tenant session data.
      handleOptionalBrowserApiError("sessionStorage.removeItem(signOut)", error);
    }
  }
  notifySignOut();
}

/** Longest wait for the sign-out popup before the app clears its own session data. */
const SIGN_OUT_POPUP_WAIT_MS = 60_000;

/**
 * Sign out the user. MSAL clears its tokens before it opens the popup. The popup only ends the
 * Microsoft session, and MSAL cannot see that the user closed it. So stop waiting after a
 * minute, and do not keep the tenant data of the app until the longer popup timeout.
 */
export async function signOut(): Promise<void> {
  const account = getActiveAccount();
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (account) {
      ensureNativeWindowOpen();
      await Promise.race([
        msalInstance.logoutPopup({
          account,
        }),
        new Promise<void>((resolve) => {
          waitTimer = setTimeout(resolve, SIGN_OUT_POPUP_WAIT_MS);
        }),
      ]);
    }
  } finally {
    clearTimeout(waitTimer);
    clearSessionData();
  }
}

/**
 * Sign out after inactivity, without a user gesture.
 * A logout popup is blocked in this case, so remove the MSAL tokens and accounts from the
 * local cache only. The Entra ID server session stays, as with any local sign-out.
 * The page then reloads at the home page so that no in-memory state remains.
 */
export async function signOutForInactivity(): Promise<void> {
  // A paused run keeps the "Leave site?" guard on. Lift it before the tokens are removed.
  markLeavingForSignOut();
  try {
    await msalInstance.clearCache();
  } finally {
    clearSessionData();
    sessionStorage.setItem(INACTIVITY_SIGN_OUT_NOTICE_KEY, "1");
    window.location.replace("/");
  }
}

/** Return true once after an inactivity sign-out, so the UI can tell the user. */
export function consumeInactivitySignOutNotice(): boolean {
  if (typeof window === "undefined") return false;
  const signedOut = sessionStorage.getItem(INACTIVITY_SIGN_OUT_NOTICE_KEY) !== null;
  sessionStorage.removeItem(INACTIVITY_SIGN_OUT_NOTICE_KEY);
  return signedOut;
}

/**
 * Check if user is authenticated
 */
export function isAuthenticated(): boolean {
  return getActiveAccount() !== null;
}
