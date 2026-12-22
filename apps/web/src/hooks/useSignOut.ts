import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useContext } from "react";
import { fire } from "@/lib/scoped";
import { signingOutAtom, signOutOnce } from "@/lib/signOutOnce";

/** `signOutOnce`, for a React view. */
export function useSignOut(): {
  signOut: () => void;
  signingOut: boolean;
} {
  const registry = useContext(RegistryContext);
  const signOut = useCallback(
    () =>
      fire(
        Effect.provideService(signOutOnce, AtomRegistry.AtomRegistry, registry)
      ),
    [registry]
  );
  return { signOut, signingOut: useAtomValue(signingOutAtom) };
}
