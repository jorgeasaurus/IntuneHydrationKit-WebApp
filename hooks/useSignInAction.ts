"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { isSignInReplaced, signIn } from "@/lib/auth/authUtils";
import { resetHydrationFlow } from "@/lib/hydration/resetHydrationFlow";
import { useWizardState } from "@/hooks/useWizardState";

/**
 * Shared sign-in and wizard-entry actions for landing and top navigation surfaces.
 */
export function useSignInAction() {
  const router = useRouter();
  const { resetWizard } = useWizardState();

  const openWizard = useCallback(() => {
    resetHydrationFlow(sessionStorage, resetWizard);
    router.push("/wizard");
  }, [resetWizard, router]);

  const signInAndOpenWizard = useCallback(async () => {
    try {
      await signIn();
      toast.success("Successfully signed in!");
      resetHydrationFlow(sessionStorage, resetWizard);
      router.push("/wizard");
    } catch (error) {
      // A newer click replaced this attempt, and its popup is still open.
      if (isSignInReplaced(error)) return;
      toast.error("Failed to sign in. Please try again.");
      console.error("Sign in error:", error);
    }
  }, [resetWizard, router]);

  return { openWizard, signInAndOpenWizard };
}
