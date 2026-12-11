import { Effect, Option, Schema, SchemaTransformation } from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";

/**
 * This browser's localStorage and sessionStorage as Effect KeyValueStores,
 * with each key read through a Schema. Storage can be missing or refused (a
 * private window, blocked site data, a full quota): opening it then gives a
 * store whose every call fails with a KeyValueStoreError, reads come back
 * empty, and the caller decides what a refused write means.
 */

export type BrowserStorageArea = "local" | "session";

const { KeyValueStoreError } = KeyValueStore;

const refused = (method: string) =>
  Effect.fail(
    new KeyValueStoreError({
      message: "This browser's storage is unavailable",
      method,
    })
  );

const unavailable = KeyValueStore.makeStringOnly({
  clear: refused("clear"),
  get: () => refused("get"),
  keys: refused("keys"),
  remove: () => refused("remove"),
  set: () => refused("set"),
  size: refused("size"),
});

const storageOf = (area: BrowserStorageArea): Storage | undefined => {
  if (typeof window === "undefined") {
    return undefined;
  }
  return area === "local" ? window.localStorage : window.sessionStorage;
};

// Reading `window.localStorage` itself throws where site data is blocked.
const areaOf = (area: BrowserStorageArea) =>
  Option.liftThrowable(storageOf)(area).pipe(
    Option.flatMap(Option.fromNullishOr)
  );

/** The KeyValueStore over one of the browser's storage areas, opened now. */
export const browserStore = (
  area: BrowserStorageArea
): KeyValueStore.KeyValueStore => storeOver(areaOf(area));

/**
 * The KeyValueStore over `storage`, when there is one: a page's own, or a
 * test's.
 */
export const storeOver = (
  storage: Option.Option<Storage>
): KeyValueStore.KeyValueStore =>
  Option.match(storage, {
    onNone: () => unavailable,
    onSome: (storage) =>
      Effect.runSync(
        Effect.provide(
          Effect.gen(function* () {
            return yield* KeyValueStore.KeyValueStore;
          }),
          KeyValueStore.layerStorage(() => storage)
        )
      ),
  });

/** One key of a storage area, holding a string a Schema reads. */
export interface StoredKey<A> {
  /** What the key holds, none when unset, unreadable or not a valid value. */
  readonly read: Effect.Effect<Option.Option<A>>;
  readonly remove: Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
  readonly write: (
    value: A
  ) => Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
}

/** `key` in `area`, its stored string decoded and encoded by `schema`. */
export const storedKey = <A>(
  area: BrowserStorageArea,
  key: string,
  schema: Schema.Codec<A, string>
): StoredKey<A> => {
  const decode = Schema.decodeUnknownOption(schema);
  const encode = Schema.encodeSync(schema);
  // Opened on each use: a test or a page can swap storage after load.
  const store = Effect.sync(() => browserStore(area));
  return {
    read: store.pipe(
      Effect.flatMap((kv) => kv.get(key)),
      Effect.map((raw) => (raw === undefined ? Option.none() : decode(raw))),
      Effect.orElseSucceed(() => Option.none<A>())
    ),
    write: (value) =>
      store.pipe(Effect.flatMap((kv) => kv.set(key, encode(value)))),
    remove: store.pipe(Effect.flatMap((kv) => kv.remove(key))),
  };
};

/** A stored key read now, for code that runs during render. */
export const readNow = <A>(stored: StoredKey<A>): Option.Option<A> =>
  Effect.runSync(stored.read);

/** Writes now; true when storage kept it. */
export const writeNow = <A>(stored: StoredKey<A>, value: A): boolean =>
  Effect.runSync(
    stored.write(value).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    )
  );

/** Removes now; true when storage let it go. */
export const removeNow = <A>(stored: StoredKey<A>): boolean =>
  Effect.runSync(
    stored.remove.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    )
  );

/** A string stored as it is. */
export const Text: Schema.Codec<string, string> = Schema.String;

/** A yes-or-no stored as "1" or "0"; anything else reads as no. */
export const Flag: Schema.Codec<boolean, string> = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform({
      decode: (stored: string) => stored === "1",
      encode: (on: boolean): string => (on ? "1" : "0"),
    })
  )
);
