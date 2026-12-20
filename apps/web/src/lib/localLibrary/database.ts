import {
  IndexedDb,
  IndexedDbDatabase,
  IndexedDbTable,
  IndexedDbVersion,
} from "@effect/platform-browser";
import { Effect, Layer, Schema } from "effect";
import { Reactivity } from "effect/reactivity";
import { DATABASE_PREFIX } from "./reader";

// The local card library's IndexedDB database, one per signed-in WorkOS
// user (`teak-library-<user id>`), so one person's cards never show for
// another on a shared browser. Sign-out deletes every one of them.

/** One card in the grid's shape, and when its signed links were fetched. */
export const CardRow = Schema.Struct({
  id: Schema.String,
  fetchedAt: Schema.Finite,
  card: Schema.Any,
});
export type CardRow = typeof CardRow.Type;

export const CardsTable = IndexedDbTable.make({
  name: "cards",
  schema: CardRow,
  keyPath: "id",
});

/** The copy's sync state: one row, `key: "sync"`. */
export const SyncRow = Schema.Struct({
  key: Schema.Literal("sync"),
  /** Changes at or after this server time are still to be read. */
  watermark: Schema.Finite,
  /** When the last full read of the library finished (client time). */
  completeAt: Schema.Finite,
  /** The shape the rows were written in; another one starts the copy over. */
  shape: Schema.Finite,
});
export type SyncRow = typeof SyncRow.Type;

export const SyncTable = IndexedDbTable.make({
  name: "sync",
  schema: SyncRow,
  keyPath: "key",
});

const V1 = IndexedDbVersion.make(CardsTable, SyncTable);

export const LibraryDb = IndexedDbDatabase.make(V1, (query) =>
  Effect.gen(function* () {
    yield* query.createObjectStore("cards");
    yield* query.createObjectStore("sync");
  })
);

export const libraryDatabaseLayer = (userId: string) =>
  LibraryDb.layer(`${DATABASE_PREFIX}${userId}`).pipe(
    Layer.provide([IndexedDb.layerWindow, Reactivity.layer])
  );
