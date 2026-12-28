import { Effect, Schema } from "effect";
import type { BackgroundContext } from "../../../backend/background/context";
import { checkKeyInNamespace } from "../../../backend/background/core";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import { newDocumentId } from "../../../backend/writes/store";
import { asGlobalFailure } from "../../../services/globalDatabase";

// The stored objects an account owns (`storage/ownership.ts`): a run
// registers each key before it uploads, so an account being deleted refuses
// them and its deletion finds every one. Ownership lives in D1
// (`account_storage_objects`), so it is registered before the vault's
// transaction opens (`prepare`); the transaction answers.

export class StorageOwnerConflict extends Schema.TaggedError<StorageOwnerConflict>()(
  "StorageOwnerConflict",
  { message: Schema.String }
) {}

const ownerConflict = () =>
  Effect.fail(new StorageOwnerConflict({ message: "storage_owner_conflict" }));

const accountClosedOrClosing = Effect.fnUntraced(function* (
  bg: BackgroundContext
) {
  const { sql } = bg.stores.global;
  const [[deletion], [owner]] = yield* Effect.all(
    [
      asGlobalFailure(
        sql`SELECT id FROM account_deletion_states WHERE user_id = ${bg.teakUserId} LIMIT 1`
      ),
      asGlobalFailure(
        sql<{
          deletedAt: number | null;
        }>`SELECT deleted_at AS "deletedAt" FROM users WHERE teak_user_id = ${bg.teakUserId} LIMIT 1`
      ),
    ],
    { concurrency: "unbounded" }
  );
  return deletion !== undefined || (owner?.deletedAt ?? null) !== null;
});

export const registerOwnedObject = Effect.fn("storage.registerOwnedObject")(
  function* (
    bg: BackgroundContext,
    {
      exportJobId,
      key,
      userId,
    }: { exportJobId?: string; key: string; userId: string }
  ) {
    yield* Effect.fromResult(checkKeyInNamespace(bg.env, key));
    if (userId !== bg.teakUserId) {
      return yield* ownerConflict();
    }
    const { sql } = bg.stores.global;
    const [closed, matches] = yield* Effect.all(
      [
        accountClosedOrClosing(bg),
        asGlobalFailure(
          sql<{
            userId: string;
          }>`SELECT user_id AS "userId" FROM account_storage_objects WHERE key = ${key} LIMIT 2`
        ),
      ],
      { concurrency: "unbounded" }
    );
    if (closed) {
      return false;
    }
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

export const registerObjectInVault = (
  call: VaultCall,
  args: Parameters<typeof registerOwnedObject>[1]
): Promise<boolean> =>
  inVault(
    call,
    (ctx, registered: boolean) =>
      Effect.succeed(registered && !ctx.account.closed),
    {
      prepare: (bg) => registerOwnedObject(bg, args),
    }
  );
