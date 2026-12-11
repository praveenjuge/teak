import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { readCardEntitlement } from "../account/profile";
import { accountDeletionStates, users } from "../global/schema";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { WriteAccount, WriteContext } from "./context";
import { queueVaultTask } from "./outbox";
import { VaultDocs } from "./store";

// How a write runs inside the caller's vault: the facts it needs from D1 are
// read first, then its work, its follow-ups (`ctx.schedule`) and the tag
// summary rebuild all run in one `transactionSync`, which commits them
// together or rolls every one back.

export interface WriteStores {
  global: GlobalDb;
  /**
   * The vault's `ctx.storage.transactionSync`. A nested call is a savepoint:
   * its writes roll back alone when it throws.
   */
  transactionSync: <T>(fn: () => T) => T;
  vault: VaultDb;
}

/** What a write's preparation can read: D1 and the environment, no vault. */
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
  const d1 = <T>(run: () => PromiseLike<T>) =>
    Effect.tryPromise({
      try: () => Promise.resolve().then(run),
      catch: (cause) => new GlobalDatabaseFailed({ cause }),
    });
  const [deletion] = yield* d1(() =>
    prepare.global
      .select({ id: accountDeletionStates.id })
      .from(accountDeletionStates)
      .where(eq(accountDeletionStates.userId, prepare.teakUserId))
      .limit(1)
  );
  const [owner] = yield* d1(() =>
    prepare.global
      .select({ deletedAt: users.deletedAt })
      .from(users)
      .where(and(eq(users.teakUserId, prepare.teakUserId)))
      .limit(1)
  );
  const deleting = deletion !== undefined;
  return {
    deleting,
    closed: deleting || (owner?.deletedAt ?? null) !== null,
    hasPremium: yield* d1(() =>
      readCardEntitlement(prepare, prepare.teakUserId)
    ),
  } satisfies WriteAccount;
});

/**
 * `work` as one write in the caller's vault: the account facts from D1
 * first (a D1 failure fails with `GlobalDatabaseFailed`), then one
 * transaction. What `work` throws rolls the transaction back and stays a
 * defect, so a Promise caller sees it as thrown.
 */
export const vaultWrite = <T>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: (ctx: WriteContext) => T
): Effect.Effect<T, GlobalDatabaseFailed> =>
  Effect.flatMap(writeAccount(prepare), (account) =>
    Effect.sync(() => inTransaction(stores, prepare, account, work))
  );

const inTransaction = <T>(
  stores: WriteStores,
  prepare: PrepareContext,
  account: WriteAccount,
  work: (ctx: WriteContext) => T
): T =>
  stores.transactionSync(() => {
    const followUps: (() => void)[] = [];
    const ctx: WriteContext = {
      account,
      docs: new VaultDocs(stores.vault, () => prepare.now),
      env: prepare.env,
      now: prepare.now,
      teakUserId: prepare.teakUserId,
      vault: stores.vault,
      schedule: (fn) => {
        followUps.push(fn);
      },
      later: (delayMs, task, args) => {
        queueVaultTask(ctx, Math.max(0, delayMs), task, args);
      },
      savepoint: (fn) => {
        const scheduled = followUps.length;
        try {
          return stores.transactionSync(fn);
        } catch (error) {
          followUps.length = scheduled;
          throw error;
        }
      },
    };
    const result = work(ctx);
    for (let next = followUps.shift(); next; next = followUps.shift()) {
      next();
    }
    return result;
  });

/** `vaultWrite` as a Promise: it rejects as D1 or `work` threw. */
export const runWrite = <T>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: (ctx: WriteContext) => T
): Promise<T> =>
  Effect.runPromise(
    vaultWrite(stores, prepare, work).pipe(
      Effect.catchTag("GlobalDatabaseFailed", (failed) =>
        Effect.die(failed.cause)
      )
    )
  );
