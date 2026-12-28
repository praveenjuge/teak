import { Effect } from "effect";
import { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { vaultIsDeleting, writeAccount } from "../account/facts";
import type { ReadError } from "../reads/appApi";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { WriteAccount, WriteContext } from "./context";
import { queueVaultTask } from "./outbox";
import { VaultDocs } from "./store";
import { type TransactionSync, transact } from "./transaction";

// How a write runs inside the caller's vault: what it needs to know of the
// account comes first, from the vault's own copy (src/backend/account/facts.ts)
// unless that is missing or old, then its work, its follow-ups (`ctx.schedule`) and the tag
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

/** The write a caller asks for: its work in the vault, never a wait. */
export type VaultWork<A, E> = (ctx: WriteContext) => Effect.Effect<A, E>;

/**
 * `work` as one write in the caller's vault: the account facts first
 * (`writeAccount`; it fails with `GlobalDatabaseFailed` only when the vault has
 * none and D1 fails), then one transaction. Whatever stops `work` or a follow-up, a refusal or a defect,
 * rolls the transaction back and is this Effect's own exit.
 */
export const vaultWrite = <A, E>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: VaultWork<A, E>
): Effect.Effect<A, E | GlobalDatabaseFailed | ReadError> =>
  Effect.flatMap(writeAccount(stores.vault, prepare), (account) =>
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
    const contextFor = (closing: boolean): WriteContext => {
      const ctx: WriteContext = {
        account: closing
          ? { ...account, closed: true, deleting: true }
          : account,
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
      return ctx;
    };
    return transact(
      stores.transactionSync,
      Effect.gen(function* () {
        // Read in the transaction, so no write gets past a deletion that
        // began while it waited.
        const ctx = contextFor(yield* vaultIsDeleting(stores.vault));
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
