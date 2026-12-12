import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Cause, Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getUserFacingErrorMessage } from "./apiErrors";
import { getTeakAccessToken } from "./oauth";

export interface TeakAuthState {
  error: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  refresh: () => void;
}

/**
 * Whether this Mac has a usable Teak sign-in. One Atom for the command, so
 * every view in it sees a sign-in or sign-out at once.
 */
export const signedInAtom = Atom.make(
  Effect.map(
    Effect.tryPromise({ try: () => getTeakAccessToken(), catch: (e) => e }),
    Boolean,
  ),
);

export function useTeakAuth(): TeakAuthState {
  const result = useAtomValue(signedInAtom);
  const refresh = useAtomRefresh(signedInAtom);
  const isLoading = AsyncResult.isInitial(result) || result.waiting;
  return {
    error:
      AsyncResult.isFailure(result) && !isLoading
        ? getUserFacingErrorMessage(Cause.squash(result.cause))
        : null,
    isAuthenticated: AsyncResult.isSuccess(result) && result.value,
    isLoading,
    refresh,
  };
}
