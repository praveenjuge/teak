import { useAtomValue } from "@effect/atom-react";
import { useCallback } from "react";
import { useAppFire } from "@/lib/appStore/useAppEffects";
import { signingOutAtom, signOutOnce } from "@/lib/signOutOnce";

/** `signOutOnce`, for a React view. */
export function useSignOut(): {
  signOut: () => void;
  signingOut: boolean;
} {
  const run = useAppFire();
  const signOut = useCallback(() => run(signOutOnce), [run]);
  return { signOut, signingOut: useAtomValue(signingOutAtom) };
}
