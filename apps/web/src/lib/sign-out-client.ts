import { Effect } from "effect";
import { clearLibrarySnapshot } from "./librarySnapshot";
import { clearLocaleCookie } from "./locale";
import { resetPostHogUser } from "./posthog-client";
import { signOutWorkos } from "./sign-out";

/** Ends the session here and goes to WorkOS's logout URL. */
export const signOut: Effect.Effect<void, unknown> = Effect.gen(function* () {
  resetPostHogUser();
  clearLibrarySnapshot();
  // The next account on this browser starts from its own language.
  clearLocaleCookie();
  const { url } = yield* Effect.tryPromise({
    try: () => signOutWorkos(),
    catch: (error) => error,
  });
  window.location.assign(url);
});
