import type { SyncEvent } from "@teak/api/sync";
import { Clock, Effect, Predicate } from "effect";
import { V1Failed } from "./v1Errors";
import { addWaitingEdit, type CardsEdit, waitsToSync } from "./waitingEdits";

// Offline saves and edits: a card write that can't reach Teak goes to the
// journal on this device, and syncs once the app is back online. This part is
// what the writes need: it holds none of the journal's code
// (`./offlineJournal.ts`), which loads on its own.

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

/** Whether no answer came to a write. It may have landed all the same. */
export const unanswered = (error: unknown): boolean =>
  (error instanceof V1Failed && error.status === undefined) ||
  Predicate.isTagged(error, "V1WriteTimedOut");

/**
 * `send`, or, when Teak can't be reached, `event` journaled to sync later,
 * answering `queued`. Without a journal (signed out, storage blocked) the write
 * fails. The write may have landed without its answer, so the vault must take
 * `event` after it as the same write once more, not as another.
 *
 * `edit` is what the write does to cards that are there already: reads show it
 * while it waits, and a later edit of the same card waits behind it, since the
 * older one would land last.
 */
export const offlineCapable = <A, E>(
  event: SyncEvent | readonly SyncEvent[] | null,
  send: Effect.Effect<A, E>,
  queued: A,
  { edit }: { edit?: CardsEdit } = {}
): Effect.Effect<A, unknown> =>
  Effect.suspend((): Effect.Effect<A, unknown> => {
    const open = journal;
    if (event === null || open === null) {
      return send;
    }
    const events = Array.isArray(event) ? event : [event as SyncEvent];
    const journaled = Effect.forEach(events, (each) => open.write(each), {
      discard: true,
    }).pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.map((now) => {
        if (edit) {
          addWaitingEdit(edit, now);
        }
        return queued;
      })
    );
    if (browserOffline() || (edit && waitsToSync(edit.cardIds))) {
      return journaled;
    }
    return send.pipe(
      Effect.catchIf(unanswered, (error) =>
        journaled.pipe(Effect.catch(() => Effect.fail(error)))
      )
    );
  });
