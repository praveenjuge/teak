import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect } from "effect";
import { signInPath } from "./authUrls";

/**
 * Where to go when signing out fails after a deletion. A signed-in visit to
 * /sign-in goes straight back to the app; `reauth` skips that and asks for
 * credentials, so the deleted account's session can't carry on.
 */
export const LEAVE_AFTER_DELETION_URL = signInPath({ reauth: true });

/**
 * Deletes the account, then signs out. Once the deletion has happened a
 * failed sign-out mustn't read as a failed deletion (inviting a retry of
 * something already done), so it leaves through the sign-in page instead.
 */
export const deleteAccountAndLeave = <E>({
  deleteAccount,
  leave,
  onDeleted,
  signOut: signOutNow,
}: {
  deleteAccount: Effect.Effect<unknown, E>;
  leave: () => void;
  onDeleted: () => void;
  signOut: Effect.Effect<void, unknown>;
}): Effect.Effect<void, E> =>
  deleteAccount.pipe(
    Effect.tap(() => Effect.sync(onDeleted)),
    Effect.andThen(
      signOutNow.pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            captureClientException(error, {
              operation: "account.delete.sign_out",
            });
            leave();
          })
        )
      )
    )
  );
