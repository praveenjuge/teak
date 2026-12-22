import type { SyncEvent } from "@teak/api/sync";
import { Effect } from "effect";
import { V1Failed } from "./v1Errors";

// Offline saves and edits (`@teak/api/sync`): a card write that can't reach
// Teak goes to the journal on this device instead of failing, and syncs to
// the vault once the app is back online (`./offlineJournal.ts`, loaded on
// its own by `OfflineSync`). This part is what the writes need: it holds
// none of the journal's code.

export interface OfflineJournal {
  /** The cards the library gains when what's waiting here syncs. */
  readonly waitingCards: Effect.Effect<number>;
  readonly write: (event: SyncEvent) => Effect.Effect<void, unknown>;
}

let journal: OfflineJournal | null = null;

export const setOfflineJournal = (next: OfflineJournal) => {
  journal = next;
  return () => {
    if (journal === next) {
      journal = null;
    }
  };
};

const browserOffline = () =>
  typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Whether a card saved now would sync to a full library and be refused, with
 * no one there to hear it: the browser is offline, and `cardCount` with the
 * cards waiting to sync is at the plan's limit.
 */
export const fullOffline = (
  account:
    | { readonly cardCount?: number; readonly cardLimit?: number | null }
    | null
    | undefined
): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const { cardCount, cardLimit } = account ?? {};
    return browserOffline() &&
      journal !== null &&
      cardCount !== undefined &&
      typeof cardLimit === "number"
      ? Effect.map(
          journal.waitingCards,
          (waiting) => cardCount + waiting >= cardLimit
        )
      : Effect.succeed(false);
  });

/**
 * Whether a write never reached Teak: the network failed before any answer.
 * A timeout isn't one: the write may have landed.
 */
export const neverReached = (error: unknown): boolean =>
  error instanceof V1Failed && error.status === undefined;

/**
 * `send`, or, when Teak can't be reached, `event` (each of them, for a write
 * to several cards) journaled to sync later, answering `queued`. Without a journal (signed out, storage blocked) the
 * write fails as it would have. `whenUnreachable` is false for a write
 * that mustn't be journaled after an attempt, such as a save that may have
 * landed: it is journaled only when the browser is offline before sending.
 */
export const offlineCapable = <A, E>(
  event: SyncEvent | readonly SyncEvent[] | null,
  send: Effect.Effect<A, E>,
  queued: A,
  { whenUnreachable = true }: { whenUnreachable?: boolean } = {}
): Effect.Effect<A, unknown> =>
  Effect.suspend((): Effect.Effect<A, unknown> => {
    const open = journal;
    if (event === null || open === null) {
      return send;
    }
    const events = Array.isArray(event) ? event : [event as SyncEvent];
    const journaled = Effect.as(
      Effect.forEach(events, (each) => open.write(each), { discard: true }),
      queued
    );
    if (browserOffline()) {
      return journaled;
    }
    return whenUnreachable
      ? send.pipe(
          Effect.catchIf(neverReached, (error) =>
            journaled.pipe(Effect.catch(() => Effect.fail(error)))
          )
        )
      : send;
  });
