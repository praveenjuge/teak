import { Effect } from "effect";
import {
  asGlobalFailure,
  GlobalDatabaseFailed,
} from "../../services/globalDatabase";
import { cardEntitlement } from "../account/profile";
import type { ReadError } from "../reads/appApi";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { WriteAccount, WriteContext } from "./context";
import { queueVaultTask } from "./outbox";
import { VaultDocs } from "./store";
import { type TransactionSync, transact } from "./transaction";

// How a write runs inside the caller's vault: the facts it needs from D1 are
// read first, then its work, its follow-ups (`ctx.schedule`) and the tag
// summary rebuild all run in one `transactionSync`, which commits them
// together or rolls every one back.

export interface WriteStores {
  global: GlobalDb;
  transactionSync: TransactionSync;
  vault: VaultDb;
}

export interface PrepareContext {
  env: ReadEnv;
  global: GlobalDb;
  now: number;
  teakUserId: string;
}

/** The account facts a write needs from D1 (`WriteAccount`). */
export const writeAccount = Effect.fn("writeAccount")(function* (
  prepare: PrepareContext
) {
  const { sql } = prepare.global;
  const [deletion] = yield* asGlobalFailure(
    sql`SELECT id FROM account_deletion_states WHERE user_id = ${prepare.teakUserId} LIMIT 1`
  );
  const [owner] = yield* asGlobalFailure(
    sql<{
      deletedAt: number | null;
    }>`SELECT deleted_at AS "deletedAt" FROM users WHERE teak_user_id = ${prepare.teakUserId} LIMIT 1`
  );
  const deleting = deletion !== undefined;
  return {
    deleting,
    closed: deleting || (owner?.deletedAt ?? null) !== null,
    hasPremium: yield* cardEntitlement(prepare, prepare.teakUserId),
  } satisfies WriteAccount;
});

/** The write a caller asks for: its work in the vault, never a wait. */
export type VaultWork<A, E> = (ctx: WriteContext) => Effect.Effect<A, E>;

/**
 * `work` as one write in the caller's vault: the account facts from D1
 * first (a D1 failure fails with `GlobalDatabaseFailed`), then one
 * transaction. Whatever stops `work` or a follow-up, a refusal or a defect,
 * rolls the transaction back and is this Effect's own exit.
 */
export const vaultWrite = <A, E>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: VaultWork<A, E>
): Effect.Effect<A, E | GlobalDatabaseFailed | ReadError> =>
  Effect.flatMap(writeAccount(prepare), (account) =>
    inTransaction(stores, prepare, account, work)
  );

const inTransaction = <A, E>(
  stores: WriteStores,
  prepare: PrepareContext,
  account: WriteAccount,
  work: VaultWork<A, E>
): Effect.Effect<A, E | ReadError> =>
  Effect.suspend(() => {
    const followUps: Effect.Effect<unknown, ReadError>[] = [];
    const ctx: WriteContext = {
      account,
      docs: new VaultDocs(stores.vault, () => prepare.now),
      env: prepare.env,
      now: prepare.now,
      teakUserId: prepare.teakUserId,
      vault: stores.vault,
      schedule: (followUp) =>
        Effect.sync(() => {
          followUps.push(followUp);
        }),
      later: (delayMs, task, args) =>
        queueVaultTask(ctx, Math.max(0, delayMs), task, args),
      savepoint: (nested) =>
        Effect.suspend(() => {
          const scheduled = followUps.length;
          return transact(stores.transactionSync, nested).pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                followUps.length = scheduled;
              })
            )
          );
        }),
    };
    return transact(
      stores.transactionSync,
      Effect.gen(function* () {
        const result = yield* work(ctx);
        for (let next = followUps.shift(); next; next = followUps.shift()) {
          yield* next;
        }
        return result;
      })
    );
  });

export const isGlobalDatabaseFailed = (
  error: unknown
): error is GlobalDatabaseFailed => error instanceof GlobalDatabaseFailed;

/** `vaultWrite` as a Promise: it rejects with D1's error or what stopped `work`. */
export const runWrite = <A, E>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: VaultWork<A, E>
): Promise<A> =>
  Effect.runPromise(
    vaultWrite(stores, prepare, work).pipe(
      Effect.catchIf(isGlobalDatabaseFailed, (failed) =>
        Effect.die(failed.cause)
      )
    )
  );
