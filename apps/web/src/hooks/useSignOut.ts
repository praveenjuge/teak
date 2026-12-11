import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { fire } from "@/lib/scoped";
import { signOut } from "@/lib/sign-out-client";

/**
 * Signs out once at a time, and says so when it fails instead of leaving
 * the person signed in without a word.
 */
export function useSignOut(): {
  signOut: () => void;
  signingOut: boolean;
} {
  const t = useTranslations("hooks.settings");
  const [signingOut, setSigningOut] = useState(false);
  const busyRef = useRef<boolean>(false);
  const run = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setSigningOut(true);
    fire(
      signOut.pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            captureClientException(error, { operation: "auth.sign_out" });
            toast.error(t("signOutFailed"));
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            busyRef.current = false;
            setSigningOut(false);
          })
        )
      )
    );
  }, [t]);
  return { signOut: run, signingOut };
}
