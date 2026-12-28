import type { Value } from "@teak/api/appApi/wireValue";
import { Effect } from "effect";
import { ReadError } from "../reads/appApi";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { VaultDocs } from "./store";

// What every write runs with. A write runs inside the caller's vault, in one
// SQLite transaction, so the card and everything kept in step with it
// (`onCardChanged`: search rows, tag rows and counts, folder rows and counts,
// card links, the embedding ledger) commit together or not at all. Vault calls never wait; what a
// write needs to know of its account is read before the transaction opens
// (`WriteAccount`).

/** What a write knows of its account (src/backend/account/facts.ts). */
export interface WriteAccount {
  closed: boolean;
  deleting: boolean;
  hasPremium: boolean;
}

export interface WriteContext {
  account: WriteAccount;
  docs: VaultDocs;
  env: ReadEnv;
  /**
   * Work to run after `delayMs`: queues a vault task (src/backend/writes/tasks.ts, by
   * its name in `VAULT_TASKS`) in the outbox, which the alarm runs once it is
   * due, in the write that claims it. Its arguments must survive JSON. A
   * follow-up with no delay is `schedule`.
   */
  later: (delayMs: number, task: string, args: Value) => Effect.Effect<void>;
  now: number;
  /**
   * Runs `work` in a nested transaction: if it doesn't succeed, its writes
   * are undone and the follow-ups it scheduled dropped, and the caller may go
   * on (`outcomeOf`). Bulk writes use it to undo a failed card's writes.
   */
  savepoint: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>;
  /**
   * Queues a follow-up a write starts (a card's link rows, a next batch):
   * `work` runs after the write's own work, in the order scheduled, inside the
   * same transaction. A follow-up may schedule more, and one that fails
   * undoes the whole write.
   */
  schedule: (work: Effect.Effect<unknown, ReadError>) => Effect.Effect<void>;
  teakUserId: string;
  vault: VaultDb;
}

export const appError = (data: Value) => new ReadError(data);

export const refuse = (code: string, message: string, extra = {}) =>
  appError({ code, message, ...extra });

export const errorCode = (error: unknown): string | null => {
  if (!(error instanceof ReadError)) {
    return null;
  }
  const data = error.data as { code?: unknown } | null;
  return data && typeof data === "object" && typeof data.code === "string"
    ? data.code
    : null;
};

export type WriteGlobal = GlobalDb;

/**
 * A check shared with the apps, which throws: its value, `refusal`'s answer
 * for what it threw, or a defect when that is null.
 */
export const checked = <A>(
  check: () => A,
  refusal: (error: unknown) => ReadError | null
): Effect.Effect<A, ReadError> =>
  Effect.try({ try: check, catch: (error): unknown => error }).pipe(
    Effect.catch((error) => {
      const refused = refusal(error);
      return refused ? Effect.fail(refused) : Effect.die(error);
    })
  );
