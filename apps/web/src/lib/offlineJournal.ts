import type { SyncEvent } from "@teak/api/sync";
import {
  deviceJournal,
  journalWrite,
  newSyncIdentity,
  syncOnce,
} from "@teak/api/syncClient";
import { Effect, Layer, Option, Queue, Schedule } from "effect";
import { EventJournal } from "effect/eventlog";
import { Socket } from "effect/socket";
import type { OfflineJournal } from "./offlineSync";
import { heard, listen, resource } from "./scoped";
import type { StoredKey } from "./storage";

// The device's journal of offline saves and edits, one IndexedDB database per
// signed-in WorkOS user so one person's entries never sync to another's vault.
// It syncs when the app opens with entries unsent, when the browser comes back
// online, and after each new entry.

export interface OfflineJournalOptions {
  /** The API base, such as `https://teakvault.com/api`. */
  readonly apiBase: string;
  readonly identityKey: StoredKey<string>;
  /**
   * Told as a sync starts; answers what to do once it is sent. If that fails,
   * both are tried again.
   */
  readonly onSync: () => Effect.Effect<void, unknown>;
  readonly open: (journal: OfflineJournal) => () => void;
  /** The signed-in person's access token, or null when signed out. */
  readonly token: Effect.Effect<string | null>;
  readonly unsentKey: StoredKey<boolean>;
  readonly userId: string;
  /** The cards the unsent entries add to the library. */
  readonly waitingKey: StoredKey<number>;
}

/** How many cards an entry adds to the library once it syncs. */
const CARDS_ADDED: Partial<Record<SyncEvent["event"], number>> = {
  CardRestored: 1,
  CardSaved: 1,
  CardTrashed: -1,
};

const RETRY = Schedule.min([
  Schedule.exponential("5 seconds", 2),
  Schedule.spaced("1 minute"),
]);

/** Keeps the journal open, and syncs it, until the Scope closes. */
export const followOfflineJournal = Effect.fnUntraced(function* (
  options: OfflineJournalOptions
) {
  const { identityKey, unsentKey, waitingKey } = options;
  const waitingCards = Effect.map(
    waitingKey.read,
    Option.getOrElse(() => 0)
  );
  const addWaiting = (cards: number) =>
    waitingCards.pipe(
      Effect.flatMap((waiting) => waitingKey.write(waiting + cards)),
      Effect.ignore
    );
  const identity = Effect.gen(function* () {
    const kept = yield* identityKey.read;
    if (Option.isSome(kept)) {
      return kept.value;
    }
    const made = yield* newSyncIdentity;
    yield* identityKey.write(made).pipe(Effect.ignore);
    return made;
  });
  // Opened by whichever needs it first; a write meanwhile waits for it.
  const services = yield* Effect.cached(
    Layer.buildWithScope(
      Layer.unwrap(
        Effect.map(identity, (identity) =>
          deviceJournal({
            identity,
            journal: EventJournal.layerIndexedDb({
              database: `teak-sync-${options.userId}`,
            }),
          })
        )
      ).pipe(Layer.merge(Socket.layerWebSocketConstructorGlobal)),
      yield* Effect.scope
    )
  );
  const kicks = yield* Queue.sliding<void>(1);
  const kick = Effect.asVoid(Queue.offer(kicks, undefined));

  // Coming back online, or a new entry, cuts the wait for the next try short.
  const retry = RETRY.pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.raceFirst(Queue.take(kicks), Effect.sleep(duration)).pipe(
        Effect.as(0)
      )
    )
  );

  const syncing = Effect.gen(function* () {
    if (!navigator.onLine) {
      // A socket that can't open would keep this try busy long after the
      // connection is back; that kicks the next one at once.
      return yield* Effect.fail("unsent" as const);
    }
    // What is journaled while this sync runs is left for the next one.
    const sending = yield* waitingCards;
    const synced = options.onSync();
    // A try the connection drops under would wait for its answer until it
    // times out, also once the connection is back.
    const sent = yield* Effect.raceFirst(
      syncOnce({ apiBase: options.apiBase, token: options.token }),
      Effect.as(heard(window, "offline"), false)
    );
    if (!sent) {
      return yield* Effect.fail("unsent" as const);
    }
    yield* unsentKey.write(false).pipe(Effect.ignore);
    yield* addWaiting(-sending);
    yield* synced;
  }).pipe(Effect.retry(retry));

  const loop = Effect.forever(
    Effect.andThen(Queue.take(kicks), Effect.ignore(syncing))
  );

  const write = (event: SyncEvent) =>
    Effect.flatMap(services, (context) =>
      journalWrite(event).pipe(Effect.provide(context))
    ).pipe(
      Effect.andThen(unsentKey.write(true).pipe(Effect.ignore)),
      Effect.andThen(addWaiting(CARDS_ADDED[event.event] ?? 0)),
      Effect.andThen(kick)
    );

  yield* listen(window, "online", () => {
    Queue.offerUnsafe(kicks, undefined);
  });
  yield* resource(() => options.open({ waitingCards, write }));
  const unsent = yield* unsentKey.read;
  if (Option.getOrElse(unsent, () => false)) {
    yield* kick;
  }
  return yield* Effect.provideContext(loop, yield* services);
});
