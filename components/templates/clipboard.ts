"use client";

import { toast } from "sonner";

/** Copy text to the browser clipboard and show a toast with the outcome. */
export async function copyTextToClipboard(
  text: string,
  successMessage: string,
  failureMessage: string
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successMessage);
  } catch {
    toast.error(failureMessage);
  }
}
