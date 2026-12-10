/* oxlint-disable react-doctor/nextjs-missing-metadata -- route metadata is defined in app/layout.tsx for this client page. */
"use client";

import { useIsAuthenticated } from "@azure/msal-react";
import { HomeLanding } from "@/components/landing/HomeLanding";
import { SignInRequiredNotice } from "@/components/landing/SignInRequiredNotice";
import { useSignInAction } from "@/hooks/useSignInAction";

export default function Home() {
  const isAuthenticated = useIsAuthenticated();
  const { openWizard, signInAndOpenWizard } = useSignInAction();

  return (
    <>
      <HomeLanding
        isAuthenticated={isAuthenticated}
        onSignInClick={signInAndOpenWizard}
        onContinue={openWizard}
      />
      <SignInRequiredNotice
        isAuthenticated={isAuthenticated}
        onSignInClick={signInAndOpenWizard}
      />
    </>
  );
}
