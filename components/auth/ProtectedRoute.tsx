"use client";

import { InteractionStatus } from "@azure/msal-browser";
import { useIsAuthenticated, useMsal } from "@azure/msal-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuthUnavailableError } from "@/components/auth/AuthAvailability";
import { Button } from "@/components/ui/button";

interface ProtectedRouteProps {
  children: React.ReactNode;
}

/** Home page URL for a signed-out visit to a protected route. The landing page can show a sign-in hint. */
export const SIGN_IN_REQUIRED_PATH = "/?signin=required";

/** Full-page message for a protected route when sign-in cannot work. */
function AuthUnavailablePage({ message }: { message: string }) {
  return (
    <main className="flex min-h-[60vh] items-center justify-center px-4">
      <div role="alert" className="max-w-md space-y-4 text-center">
        <h1 className="text-2xl font-semibold">Sign-in is unavailable</h1>
        <p className="text-muted-foreground">{message}</p>
        <Button asChild>
          <Link href="/">Back to home page</Link>
        </Button>
      </div>
    </main>
  );
}

/** Full-page message while the Microsoft sign-out window is open. */
function SigningOutPage() {
  return (
    <main className="flex min-h-[60vh] items-center justify-center px-4">
      <p role="status" className="text-muted-foreground">
        Signing out…
      </p>
    </main>
  );
}

/**
 * Protected route wrapper.
 * Renders nothing until MSAL startup completes, so the server HTML and the first client render
 * agree. After startup, a signed-out user goes to the home page with a sign-in hint. A user who
 * signs out on this page sees a message until the sign-out ends, and then the home page without
 * the hint. A sign-in or sign-out window from an earlier page does not hold up the redirect:
 * MSAL cannot see that the user closed it, and reports it as open for minutes.
 * If MSAL is not configured or failed to initialize, startup never completes, so the route
 * shows the error instead of waiting.
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const isAuthenticated = useIsAuthenticated();
  const { inProgress } = useMsal();
  const authError = useAuthUnavailableError();
  const [wasAuthenticated, setWasAuthenticated] = useState(false);
  if (isAuthenticated && !wasAuthenticated) setWasAuthenticated(true);

  const isStarting =
    inProgress === InteractionStatus.Startup || inProgress === InteractionStatus.HandleRedirect;
  const isSigningOut =
    !isAuthenticated && wasAuthenticated && inProgress === InteractionStatus.Logout;
  const shouldRedirect = !authError && !isAuthenticated && !isStarting && !isSigningOut;
  const router = useRouter();

  useEffect(() => {
    if (shouldRedirect) {
      // oxlint-disable-next-line react-doctor/nextjs-no-client-side-redirect -- MSAL authentication state is client-only
      router.replace(wasAuthenticated ? "/" : SIGN_IN_REQUIRED_PATH);
    }
  }, [shouldRedirect, wasAuthenticated, router]);

  // Cached accounts can make isAuthenticated true, but without MSAL no token request can succeed.
  if (authError) {
    return <AuthUnavailablePage message={authError} />;
  }

  if (isSigningOut) {
    return <SigningOutPage />;
  }

  if (!isAuthenticated) {
    return null;
  }

  return <>{children}</>;
}
