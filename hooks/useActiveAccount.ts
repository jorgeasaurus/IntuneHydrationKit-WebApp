"use client";

import type { AccountInfo } from "@azure/msal-browser";
import { useMsal } from "@azure/msal-react";

/**
 * Return the active MSAL account, falling back to the first cached account when none is marked active.
 */
export function useActiveAccount(): AccountInfo | null {
  const { instance, accounts } = useMsal();
  return instance?.getActiveAccount?.() ?? accounts[0] ?? null;
}
