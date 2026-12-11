import { Effect, Schema } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import type { BackgroundContext } from "../../../backend/background/context";
import { assertKeyInNamespace } from "../../../backend/background/core";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import { newDocumentId } from "../../../backend/writes/store";
import { asGlobalFailure } from "../../../services/globalDatabase";

// The stored objects an account owns (`storage/ownership.ts`): a run
// registers each key before it uploads, so an account being deleted refuses
// them and its deletion finds every one. Ownership lives in D1
// (`account_storage_objects`), so it is registered before the vault's
// transaction opens (`prepare`); the transaction answers.

/** A key another account owns, or a registration for someone else. */
export class StorageOwnerConflict extends Schema.TaggedError<StorageOwnerConflict>()(
  "StorageOwnerConflict",
  { message: Schema.String }
) {}

const ownerConflict = () =>
  Effect.fail(new StorageOwnerConflict({ message: "storage_owner_conflict" }));

/** `accountClosedOrClosing`. */
const accountClosedOrClosing = Effect.fnUntraced(function* (
  bg: BackgroundContext
) {
  const { sql } = bg.stores.global;
  const [deletion] = yield* asGlobalFailure(
    sql`SELECT id FROM account_deletion_states WHERE user_id = ${bg.teakUserId} LIMIT 1`
  );
  if (deletion) {
    return true;
  }
  const [owner] = yield* asGlobalFailure(
    sql<{
      deletedAt: number | null;
    }>`SELECT deleted_at AS "deletedAt" FROM users WHERE teak_user_id = ${bg.teakUserId} LIMIT 1`
  );
  return (owner?.deletedAt ?? null) !== null;
});

/**
 * `registerOwnedObject`: records that the vault's owner owns `key`, unless
 * the account is closed or closing (false). A key another account owns is
 * refused.
 */
export const registerOwnedObject = Effect.fn("storage.registerOwnedObject")(
  function* (
    bg: BackgroundContext,
    {
      exportJobId,
      key,
      userId,
    }: { exportJobId?: string; key: string; userId: string }
  ) {
    yield* Effect.try({
      try: () => assertKeyInNamespace(bg.env, key),
      catch: (error): unknown => error,
    });
    // A vault registers keys for its own owner only.
    if (userId !== bg.teakUserId) {
      return yield* ownerConflict();
    }
    if (yield* accountClosedOrClosing(bg)) {
      return false;
    }
    const { sql } = bg.stores.global;
    const matches = yield* asGlobalFailure(
      sql<{
        userId: string;
      }>`SELECT user_id AS "userId" FROM account_storage_objects WHERE key = ${key} LIMIT 2`
    );
    if (matches.some((row) => row.userId !== userId) || matches.length > 1) {
      return yield* ownerConflict();
    }
    if (matches.length === 0) {
      yield* asGlobalFailure(
        sql`INSERT INTO account_storage_objects ${sql.insert({
          id: newDocumentId(),
          creation_time: bg.now(),
          user_id: userId,
          key,
          export_job_id: exportJobId ?? null,
        })}`
      );
    }
    return true;
  }
);

/**
 * A run's registration of a key it is about to upload: false when the
 * account is closed or closing (it may have started closing since the key
 * was registered), so nothing may be uploaded.
 */
export const registerObjectInVault = (
  call: VaultCall,
  args: Parameters<typeof registerOwnedObject>[1]
): Promise<boolean> =>
  inVault(
    call,
    (ctx, registered: boolean) => registered && !ctx.account.closed,
    {
      prepare: (bg) => runRejectingAsThrown(registerOwnedObject(bg, args)),
    }
  );
