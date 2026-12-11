import type { SyncEvent } from "@teak/api/sync";
import {
  deviceJournal,
  journalWrite,
  newSyncIdentity,
  syncOnce,
} from "@teak/api/syncClient";
import {
  Effect,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Queue,
  Schedule,
} from "effect";
import { EventJournal } from "effect/eventlog";
import { Socket } from "effect/socket";
import type { OfflineJournal } from "./offlineSync";
import type { StoredKey } from "./storage";

// The device's journal of offline saves and edits (`./offlineSync.ts`), in
// IndexedDB, one database per signed-in WorkOS user so one person's entries
// never sync to another's vault. It syncs when the app opens with entries
// unsent, when the browser comes back online, and after each new entry.
// Loaded on its own; it takes what it needs from the app as arguments.

export interface OfflineJournalOptions {
  /** The API base, such as `https://teakvault.com/api`. */
  readonly apiBase: string;
  /** Where the device's identity is kept (`newSyncIdentity`). */
  readonly identityKey: StoredKey<string>;
  /** Called after entries reached the vault, to read the library again. */
  readonly onSynced: () => void;
  /** Opens the app's writes to the journal (`setOfflineJournal`). */
  readonly open: (journal: OfflineJournal) => () => void;
  /** The signed-in person's access token, or null when signed out. */
  readonly token: Effect.Effect<string | null>;
  /** Whether the journal holds entries the vault hasn't acknowledged. */
  readonly unsentKey: StoredKey<boolean>;
  /** The signed-in WorkOS user, naming the journal. */
  readonly userId: string;
}

/** How long to wait before trying an unfinished sync again. */
const RETRY = Schedule.min([
  Schedule.exponential("5 seconds", 2),
  Schedule.spaced("5 minutes"),
]);

/** Starts the journal; the answer stops it. */
export const startOfflineJournal = (options: OfflineJournalOptions) => {
  const { identityKey, unsentKey } = options;
  const identity = Effect.gen(function* () {
    const kept = yield* identityKey.read;
    if (Option.isSome(kept)) {
      return kept.value;
    }
    const made = yield* newSyncIdentity;
    yield* identityKey.write(made).pipe(Effect.ignore);
    return made;
  });
  const runtime = ManagedRuntime.make(
    Layer.unwrap(
      Effect.map(identity, (identity) =>
        deviceJournal({
          identity,
          journal: EventJournal.layerIndexedDb({
            database: `teak-sync-${options.userId}`,
          }),
        })
      )
    ).pipe(Layer.merge(Socket.layerWebSocketConstructorGlobal))
  );
  const kicks = Effect.runSync(Queue.sliding<void>(1));
  const kick = Effect.asVoid(Queue.offer(kicks, undefined));

  const syncing = Effect.gen(function* () {
    const synced = yield* syncOnce({
      apiBase: options.apiBase,
      token: options.token,
    });
    if (!synced) {
      return yield* Effect.fail("unsent" as const);
    }
    yield* unsentKey.write(false).pipe(Effect.ignore);
    yield* Effect.sync(options.onSynced);
  }).pipe(Effect.retry(RETRY));

  const loop = Effect.forever(
    Effect.andThen(Queue.take(kicks), Effect.ignore(syncing))
  );

  const write = (event: SyncEvent) =>
    Effect.flatMap(runtime.contextEffect, (context) =>
      journalWrite(event).pipe(Effect.provide(context))
    ).pipe(
      Effect.andThen(unsentKey.write(true).pipe(Effect.ignore)),
      Effect.andThen(kick)
    );

  const onOnline = () => Effect.runFork(kick);
  const fiber = runtime.runFork(
    Effect.gen(function* () {
      const unsent = yield* unsentKey.read;
      if (Option.getOrElse(unsent, () => false)) {
        yield* kick;
      }
      return yield* loop;
    })
  );
  window.addEventListener("online", onOnline);
  const close = options.open({ write });
  return () => {
    close();
    window.removeEventListener("online", onOnline);
    Effect.runFork(
      Fiber.interrupt(fiber).pipe(Effect.andThen(runtime.disposeEffect))
    );
  };
};
