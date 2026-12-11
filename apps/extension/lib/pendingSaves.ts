import * as IndexedDb from "@effect/platform-browser/IndexedDb";
import * as IndexedDbDatabase from "@effect/platform-browser/IndexedDbDatabase";
import * as IndexedDbTable from "@effect/platform-browser/IndexedDbTable";
import * as IndexedDbVersion from "@effect/platform-browser/IndexedDbVersion";
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
  Semaphore,
} from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { browser } from "wxt/browser";
import { browserCall } from "./browserCall";
import { layerSessionStorage } from "./browserStorage";
import { isPrivateSession } from "./privateSession";
import type { FileUploadInput } from "./saveFileToTeak";
import type { SaveToTeakInput } from "./saveToTeak";

export type PendingSave = {
  id: string;
  createdAt: number;
  firstAttemptAt?: number;
  ownerId?: string;
} & (
  | { kind: "content"; input: SaveToTeakInput }
  | { kind: "asset"; assetUrl: string; link?: true }
  | { kind: "file"; input: FileUploadInput }
);

const MAX_PENDING_SAVES = 20;
const TOO_MANY_PENDING = "Finish your pending saves before adding more.";

export class TooManyPendingSaves extends Data.TaggedError(
  "TooManyPendingSaves"
) {
  override readonly message = TOO_MANY_PENDING;
}

export class PendingSaveStoreFailed extends Data.TaggedError(
  "PendingSaveStoreFailed"
)<{ cause: unknown }> {
  override readonly message = "Could not preserve the pending save.";
}

const SaveSource = Schema.Literals([
  "context-menu",
  "context-menu-asset",
  "inline-post",
  "popup-auto-save",
  "popup-file",
  "shortcut",
]);
const ContentInput = Schema.Struct({
  content: Schema.String,
  enforceAllowedHosts: Schema.optional(Schema.Boolean),
  idempotencyKey: Schema.optional(Schema.String),
  pageSnapshotKey: Schema.optional(Schema.String),
  source: SaveSource,
  sourceTitle: Schema.optional(Schema.String),
  sourceUrl: Schema.optional(Schema.String),
});
const FileInput = Schema.Struct({
  bytes: Schema.instanceOf(Blob),
  fileName: Schema.String,
  idempotencyKey: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  source: Schema.Literals(["context-menu-asset", "popup-file"]),
  uploaded: Schema.optional(
    Schema.Struct({
      fileEtag: Schema.optional(Schema.String),
      fileKey: Schema.String,
    })
  ),
});
const Header = {
  id: Schema.String,
  createdAt: Schema.Number,
  firstAttemptAt: Schema.optional(Schema.Number),
  ownerId: Schema.optional(Schema.String),
};
const ContentSave = Schema.Struct({
  ...Header,
  kind: Schema.Literal("content"),
  input: ContentInput,
});
const AssetSave = Schema.Struct({
  ...Header,
  kind: Schema.Literal("asset"),
  assetUrl: Schema.String,
  link: Schema.optional(Schema.Literal(true)),
});
const FileSave = Schema.Struct({
  ...Header,
  kind: Schema.Literal("file"),
  input: FileInput,
});

/** A save that hasn't reached Teak yet, as the queue keeps it. */
export const PendingSaveSchema = Schema.Union([
  ContentSave,
  AssetSave,
  FileSave,
]);
/** The saves `browser.storage` can hold: everything but a file. */
const StorableSave = Schema.Union([ContentSave, AssetSave]);

const decodeSave = Schema.decodeUnknownEffect(PendingSaveSchema);

/**
 * IndexedDB rows are one flat struct: its table schema can't be a union. Every
 * row the extension wrote before moving to Effect still reads back.
 */
const SavesTable = IndexedDbTable.make({
  name: "saves",
  schema: Schema.Struct({
    ...Header,
    kind: Schema.Literals(["content", "asset", "file"]),
    input: Schema.optional(Schema.Union([ContentInput, FileInput])),
    assetUrl: Schema.optional(Schema.String),
    link: Schema.optional(Schema.Literal(true)),
  }),
  keyPath: "id",
});

/**
 * Version 1 is the database the extension has always opened
 * (`teak-pending-saves`, store `saves`, key `id`), so saves already waiting
 * in it carry over.
 */
class PendingSavesDb extends IndexedDbDatabase.make(
  IndexedDbVersion.make(SavesTable),
  (db) => db.createObjectStore("saves")
) {}

export class PendingSaves extends Context.Service<
  PendingSaves,
  {
    /** Adds a save, unless 20 are already waiting. */
    readonly add: (
      save: PendingSave
    ) => Effect.Effect<void, TooManyPendingSaves | PendingSaveStoreFailed>;
    readonly get: (
      id: string
    ) => Effect.Effect<PendingSave | undefined, PendingSaveStoreFailed>;
    readonly ids: Effect.Effect<string[], PendingSaveStoreFailed>;
    readonly put: (
      save: PendingSave
    ) => Effect.Effect<void, PendingSaveStoreFailed>;
    readonly remove: (
      id: string
    ) => Effect.Effect<void, PendingSaveStoreFailed>;
    /** Whether a file outlives the popup and a restart of the background. */
    readonly retainsFiles: boolean;
  }
>()("teak/extension/PendingSaves") {
  /**
   * IndexedDB keeps file Blobs across popup closure and worker restarts. It
   * belongs to the extension origin; page content scripts can't reach it.
   */
  static readonly layerIndexedDb = Layer.effect(
    PendingSaves,
    Effect.gen(function* () {
      const db = yield* PendingSavesDb.getQueryBuilder;
      const saves = db.from("saves");
      const failed = (cause: unknown) => new PendingSaveStoreFailed({ cause });
      const toRow = (save: PendingSave) =>
        save as unknown as (typeof SavesTable.tableSchema)["Type"];
      return PendingSaves.of({
        retainsFiles: true,
        ids: saves.select().pipe(
          Effect.map((rows) => rows.map((row) => row.id)),
          Effect.mapError(failed)
        ),
        get: (id) =>
          saves
            .select()
            .equals(id)
            .first()
            .pipe(
              Effect.flatMap(decodeSave),
              Effect.map((save) => save as PendingSave),
              Effect.catchTag("NoSuchElementError", () =>
                Effect.succeed(undefined)
              ),
              Effect.mapError(failed)
            ),
        put: (save) =>
          saves
            .upsert(toRow(save))
            .pipe(Effect.asVoid, Effect.mapError(failed)),
        remove: (id) => saves.delete().equals(id).pipe(Effect.mapError(failed)),
        add: (save) =>
          Effect.gen(function* () {
            if ((yield* saves.count()) >= MAX_PENDING_SAVES) {
              return yield* new TooManyPendingSaves();
            }
            yield* saves.insert(toRow(save));
          }).pipe(
            db.withTransaction({ tables: ["saves"], mode: "readwrite" }),
            Effect.mapError((error) =>
              error._tag === "TooManyPendingSaves" ? error : failed(error)
            )
          ),
      });
    })
  ).pipe(
    Layer.provide(PendingSavesDb.layer("teak-pending-saves")),
    Layer.provide(
      Layer.sync(IndexedDb.IndexedDb, () =>
        IndexedDb.make({
          indexedDB: globalThis.indexedDB,
          IDBKeyRange: globalThis.IDBKeyRange,
        })
      )
    )
  );

  /**
   * Firefox's private session can't open IndexedDB. Text and asset saves wait
   * in `browser.storage.session`; a file waits in memory for its own upload.
   */
  static readonly layerSession = Layer.effect(
    PendingSaves,
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(
        KeyValueStore.prefix(
          yield* KeyValueStore.KeyValueStore,
          "teakPendingSave:"
        ),
        StorableSave
      );
      const files = new Map<string, PendingSave>();
      const lock = yield* Semaphore.make(1);
      const failed = (cause: unknown) => new PendingSaveStoreFailed({ cause });
      const ids = store.keys.pipe(
        Effect.map((keys) => [...keys, ...files.keys()]),
        Effect.mapError(failed)
      );
      const put = (save: PendingSave) =>
        save.kind === "file"
          ? Effect.sync(() => {
              files.set(save.id, save);
            })
          : store.set(save.id, save).pipe(Effect.mapError(failed));
      return PendingSaves.of({
        retainsFiles: false,
        ids,
        get: (id) =>
          files.has(id)
            ? Effect.succeed(files.get(id))
            : store.get(id).pipe(
                Effect.map(
                  (save) =>
                    Option.getOrUndefined(save) as PendingSave | undefined
                ),
                Effect.mapError(failed)
              ),
        put,
        remove: (id) =>
          Effect.sync(() => files.delete(id)).pipe(
            Effect.andThen(store.remove(id)),
            Effect.mapError(failed)
          ),
        add: (save) =>
          Effect.gen(function* () {
            if ((yield* ids).length >= MAX_PENDING_SAVES) {
              return yield* new TooManyPendingSaves();
            }
            yield* put(save);
          }).pipe(lock.withPermits(1)),
      });
    })
  ).pipe(Layer.provide(layerSessionStorage));

  /** The store this browser session can keep. */
  static readonly layer = Layer.unwrap(
    Effect.sync(() =>
      isPrivateSession()
        ? PendingSaves.layerSession
        : PendingSaves.layerIndexedDb
    )
  );
}

/**
 * Tells the popup the queue changed, through `browser.storage.local` so a
 * closed popup reads it when it opens.
 */
const notifyQueueChange = Effect.flatMap(Clock.currentTimeMillis, (now) =>
  browserCall("storage.set", () =>
    browser.storage.local.set({ teakPendingSaveChanged: now })
  )
).pipe(Effect.ignore);

export const storePendingSave = Effect.fn("PendingSaves.store")(function* (
  save: PendingSave
) {
  yield* (yield* PendingSaves).add(save);
  yield* notifyQueueChange;
});

export const removePendingSave = Effect.fn("PendingSaves.remove")(function* (
  id: string
) {
  yield* (yield* PendingSaves).remove(id);
  yield* notifyQueueChange;
});

export const waitingSaveIds = (
  ids: readonly string[],
  running: { has: (id: string) => boolean }
) => ids.filter((id) => !running.has(id));

/**
 * The popup's own copy of the queue: it writes a file there before asking
 * the background to upload it, so a closed popup doesn't lose it.
 */
const popupRuntime = ManagedRuntime.make(PendingSaves.layer);

export const pendingSaveStore = () => ({
  retainsFiles: !isPrivateSession(),
});

export const storePendingSaveFromPopup = (save: PendingSave) =>
  popupRuntime.runPromise(storePendingSave(save));
