import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { toast } from "@/components/ui/toast";
import { translationsAtom } from "./i18n";
import { signOut } from "./sign-out-client";

export const signingOutAtom = Atom.make(false).pipe(Atom.keepAlive);

/**
 * Signs out once at a time, and says so when it fails instead of leaving
 * the person signed in without a word.
 */
export const signOutOnce = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  if (registry.get(signingOutAtom)) {
    return;
  }
  registry.set(signingOutAtom, true);
  yield* signOut.pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        captureClientException(error, { operation: "auth.sign_out" });
        const t = registry.get(translationsAtom).t("hooks.settings");
        toast.error(t("signOutFailed"));
      })
    ),
    Effect.ensuring(Effect.sync(() => registry.set(signingOutAtom, false)))
  );
});
