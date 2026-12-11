import type { SyncEvent } from "@teak/api/sync";
import {
  deviceJournal,
  journalWrite,
  newSyncIdentity,
  syncOnce,
} from "@teak/api/syncClient";
import { Effect, type Fiber, Layer, ManagedRuntime, Schedule } from "effect";
import { EventJournal } from "effect/eventlog";
import type * as KeyValueStore from "effect/persistence/KeyValueStore";
import { Socket } from "effect/socket";
import type { PatchCardPayload } from "../types/messages";

// The popup's card edits, kept while offline (`@teak/api/sync`): an edit
// that can't reach Teak goes to an effect/eventlog journal in the
// extension's IndexedDB, one per account, and syncs to the account's vault
// over the sync socket once it can. Saves keep their own queue
// (`./pendingSaves.ts`), which also holds files.

export interface EditJournalOptions {
  /** The API base, read when a sync starts. */
  readonly apiBase: () => string;
  /** The account edits are for; none when signed out. */
  readonly owner: Effect.Effect<string | undefined>;
  readonly runFork: (
    effect: Effect.Effect<unknown, unknown>
  ) => Fiber.Fiber<unknown, unknown>;
  /** Where the identity and the unsent mark are kept (`browser.storage.local`). */
  readonly store: KeyValueStore.KeyValueStore;
  /** The signed-in user's token. */
  readonly token: Effect.Effect<string | null>;
}

/** How long to wait before trying an unfinished sync again. */
const RETRY = Schedule.min([
  Schedule.exponential("5 seconds", 2),
  Schedule.spaced("5 minutes"),
]);

/** The journal's event for one popup edit. */
export const editEvent = ({
  cardId,
  notes,
  tags,
}: PatchCardPayload): SyncEvent => ({
  event: "CardEdited",
  payload: {
    cardId,
    changes: {
      ...(tags === undefined ? {} : { tags }),
      ...(notes === undefined ? {} : { notes }),
    },
  },
});

/** One account's journal, with the socket constructor syncs need. */
const journalRuntime = <E>(identity: Effect.Effect<string, E>, owner: string) =>
  ManagedRuntime.make(
    Layer.unwrap(
      Effect.map(identity, (identity) =>
        deviceJournal({
          identity,
          journal: EventJournal.layerIndexedDb({
            database: `teak-sync-${owner}`,
          }),
        })
      )
    ).pipe(Layer.merge(Socket.layerWebSocketConstructorGlobal))
  );

type JournalRuntime = ReturnType<
  typeof journalRuntime<KeyValueStore.KeyValueStoreError>
>;

export const makeEditJournal = (options: EditJournalOptions) => {
  const { store } = options;
  const identityKey = (owner: string) => `teakSyncIdentity:${owner}`;
  const unsentKey = (owner: string) => `teakSyncUnsent:${owner}`;
  let open:
    | { readonly owner: string; readonly runtime: JournalRuntime }
    | undefined;
  let syncing: Fiber.Fiber<unknown, unknown> | undefined;

  const identity = (owner: string) =>
    Effect.gen(function* () {
      const kept = yield* store.get(identityKey(owner));
      if (kept !== undefined) {
        return kept;
      }
      const made = yield* newSyncIdentity;
      yield* store.set(identityKey(owner), made);
      return made;
    });

  const runtimeFor = (owner: string) => {
    if (open?.owner === owner) {
      return open.runtime;
    }
    const previous = open;
    const runtime = journalRuntime(identity(owner), owner);
    open = { owner, runtime };
    if (previous) {
      options.runFork(previous.runtime.disposeEffect);
    }
    return runtime;
  };

  /** Sends what the journal holds for `owner`, trying again until it goes. */
  const syncFor = (owner: string) =>
    Effect.gen(function* () {
      const runtime = runtimeFor(owner);
      const context = yield* runtime.contextEffect;
      const synced = yield* syncOnce({
        apiBase: options.apiBase(),
        token: options.token,
      }).pipe(Effect.provide(context));
      if (!synced) {
        return yield* Effect.fail("unsent" as const);
      }
      yield* store.remove(unsentKey(owner));
    }).pipe(Effect.retry(RETRY), Effect.withSpan("EditJournal.sync"));

  /** Starts a sync when the account has unsent edits and none is running. */
  const kick: Effect.Effect<void> = Effect.gen(function* () {
    const owner = yield* options.owner;
    if (!owner || syncing) {
      return;
    }
    const unsent = yield* store.get(unsentKey(owner));
    if (unsent === undefined) {
      return;
    }
    syncing = options.runFork(
      syncFor(owner).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            syncing = undefined;
          })
        )
      )
    );
  }).pipe(Effect.ignore);

  /** Keeps an edit to send later; false when there is no account to keep it for. */
  const write = (payload: PatchCardPayload): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const owner = yield* options.owner;
      if (!owner) {
        return false;
      }
      const context = yield* runtimeFor(owner).contextEffect;
      yield* journalWrite(editEvent(payload)).pipe(Effect.provide(context));
      yield* store.set(unsentKey(owner), "1");
      yield* kick;
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.as(Effect.logWarning("Couldn't keep the edit", cause), false)
      ),
      Effect.withSpan("EditJournal.write")
    );

  return { kick, write };
};
