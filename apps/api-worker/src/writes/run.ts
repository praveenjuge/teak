import { and, eq } from "drizzle-orm";
import { accountDeletionStates, users } from "../global/schema";
import { readCardEntitlement } from "../reads/account/profile";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import { vaultTasks } from "../vault/schema";
import type { WriteAccount, WriteContext } from "./context";
import { VaultDocs } from "./store";
import { refreshTagSummary } from "./tags/tagSummary";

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
const readWriteAccount = async (
  prepare: PrepareContext
): Promise<WriteAccount> => {
  const [deletion] = await prepare.global
    .select({ id: accountDeletionStates.id })
    .from(accountDeletionStates)
    .where(eq(accountDeletionStates.userId, prepare.teakUserId))
    .limit(1);
  const [owner] = await prepare.global
    .select({ deletedAt: users.deletedAt })
    .from(users)
    .where(and(eq(users.teakUserId, prepare.teakUserId)))
    .limit(1);
  const deleting = deletion !== undefined;
  return {
    deleting,
    closed: deleting || (owner?.deletedAt ?? null) !== null,
    hasPremium: await readCardEntitlement(prepare, prepare.teakUserId),
  };
};

/** Runs `work` as one write in the caller's vault. */
export const runWrite = async <T>(
  stores: WriteStores,
  prepare: PrepareContext,
  work: (ctx: WriteContext) => T
): Promise<T> => {
  const account = await readWriteAccount(prepare);
  return stores.transactionSync(() => {
    const followUps: (() => void)[] = [];
    const ctx: WriteContext = {
      account,
      docs: new VaultDocs(stores.vault, () => prepare.now),
      env: prepare.env,
      now: prepare.now,
      tagSummary: { dirty: false },
      teakUserId: prepare.teakUserId,
      vault: stores.vault,
      schedule: (fn) => {
        followUps.push(fn);
      },
      later: (delayMs, task, args) => {
        stores.vault
          .insert(vaultTasks)
          .values({
            name: task,
            args,
            runAt: prepare.now + Math.max(0, delayMs),
            createdAt: prepare.now,
          })
          .run();
      },
      savepoint: (fn) => {
        const scheduled = followUps.length;
        const dirty = ctx.tagSummary.dirty;
        try {
          return stores.transactionSync(fn);
        } catch (error) {
          followUps.length = scheduled;
          ctx.tagSummary.dirty = dirty;
          throw error;
        }
      },
    };
    const result = work(ctx);
    for (let next = followUps.shift(); next; next = followUps.shift()) {
      next();
    }
    if (ctx.tagSummary.dirty) {
      refreshTagSummary(ctx);
    }
    return result;
  });
};
