import type { Value } from "@teak/shared/wireValue";
import { ReadError } from "../reads/appApi";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { VaultDocs } from "./store";

// What every write runs with. A write runs inside the caller's vault, in one
// SQLite transaction, so the card and everything kept in step with it
// (`onCardChanged`: search rows, tag rows and counts, folder rows and counts,
// card links, the embedding ledger) commit together or not at all. Vault calls are synchronous; anything a
// write needs from D1 is read before the transaction opens (`WriteAccount`).

/** Facts from D1 a write needs, read before its transaction. */
export interface WriteAccount {
  /** The account is deleted or being deleted (`accountClosedOrClosing`). */
  closed: boolean;
  /** An account deletion is running (`accountDeletionStates`). */
  deleting: boolean;
  /** Pro, or billing is off (`readCardEntitlement`). */
  hasPremium: boolean;
}

export interface WriteContext {
  account: WriteAccount;
  docs: VaultDocs;
  env: ReadEnv;
  /**
   * Work to run after `delayMs`: queues a vault task (src/writes/tasks.ts, by
   * its name in `VAULT_TASKS`) in the outbox, which the alarm runs once it is
   * due, in the write that claims it. Its arguments must survive JSON. A
   * follow-up with no delay is `schedule`.
   */
  later: (delayMs: number, task: string, args: Value) => void;
  /** The time the write runs at, in ms, the same for the whole write. */
  now: number;
  /**
   * Runs `fn` in a nested transaction: if it throws, its writes are undone
   * (and the follow-ups it scheduled dropped) and the rest of the write goes
   * on. Bulk writes use it to undo a failed card's writes.
   */
  savepoint: <T>(fn: () => T) => T;
  /**
   * Queues a follow-up a card write starts (a card's tag sync, its link rows):
   * `fn` runs after the write's own work, in the order scheduled, inside the
   * same transaction. A follow-up may schedule more.
   */
  schedule: (fn: () => void) => void;
  /** Set when the tag summary must be rebuilt before the write commits. */
  tagSummary: { dirty: boolean };
  teakUserId: string;
  vault: VaultDb;
}

/**
 * An app error: a refusal whose data (usually `{ code, message }`) reaches
 * the caller as the app API's or `/v1`'s error.
 */
export const appError = (data: Value) => new ReadError(data);

/** A refusal with `{ code, message }`. */
export const refuse = (code: string, message: string, extra = {}) =>
  appError({ code, message, ...extra });

/** The error code a refusal carries, or null for anything else. */
export const errorCode = (error: unknown): string | null => {
  if (!(error instanceof ReadError)) {
    return null;
  }
  const data = error.data as { code?: unknown } | null;
  return data && typeof data === "object" && typeof data.code === "string"
    ? data.code
    : null;
};

/** The D1 database a write's preparation reads. */
export type WriteGlobal = GlobalDb;
