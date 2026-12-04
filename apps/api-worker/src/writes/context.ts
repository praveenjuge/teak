import type { Value } from "convex/values";
import { ReadError } from "../reads/appApi";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import type { VaultDocs } from "./store";

// What every write runs with. A write is Convex's mutation, hand-ported: it
// runs inside the caller's vault, in one SQLite transaction, so the card and
// everything Convex's `onCardChanged` keeps in step with it (search rows, tag
// rows and counts, folder rows and counts, card links, the embedding ledger)
// commit together or not at all. Vault calls are synchronous; anything a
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
   * Convex's `ctx.scheduler.runAfter(delayMs, ...)` with a delay: stores a
   * vault task (src/writes/tasks.ts, by its name in `VAULT_TASKS`) that the
   * vault's alarm runs once it is due, in a write of its own. Its arguments
   * must survive JSON. A follow-up with no delay is `schedule`.
   */
  later: (delayMs: number, task: string, args: Value) => void;
  /** The time the write runs at, in ms: Convex's `Date.now()` in a mutation. */
  now: number;
  /**
   * Runs `fn` in a nested transaction: if it throws, its writes are undone
   * (and the follow-ups it scheduled dropped) and the rest of the write goes
   * on. Convex has no savepoints, so its bulk writes undo a failed card's
   * writes by hand; here the vault does.
   */
  savepoint: <T>(fn: () => T) => T;
  /**
   * Convex's `ctx.scheduler.runAfter(0, ...)` for the follow-ups a card
   * write starts (a card's tag sync, its link rows): `fn` runs after the
   * write's own work, in the order scheduled, inside the same transaction.
   * A follow-up may schedule more.
   */
  schedule: (fn: () => void) => void;
  /** Set when the tag summary must be rebuilt before the write commits. */
  tagSummary: { dirty: boolean };
  teakUserId: string;
  vault: VaultDb;
}

/**
 * Convex's `ConvexError`: a refusal whose data (usually `{ code, message }`)
 * reaches the caller as the app API's or `/v1`'s error.
 */
export const convexError = (data: Value) => new ReadError(data);

/** A refusal with Convex's `{ code, message }`. */
export const refuse = (code: string, message: string, extra = {}) =>
  convexError({ code, message, ...extra });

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
