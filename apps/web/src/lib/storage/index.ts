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

const areaOf = (area: BrowserStorageArea) =>
  Option.liftThrowable(storageOf)(area).pipe(
    Option.flatMap(Option.fromNullishOr)
  );

export const browserStore = (
  area: BrowserStorageArea
): KeyValueStore.KeyValueStore => storeOver(areaOf(area));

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

export interface StoredKey<A> {
  readonly read: Effect.Effect<Option.Option<A>>;
  readonly remove: Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
  readonly write: (
    value: A
  ) => Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
}

export const storedKey = <A>(
  area: BrowserStorageArea,
  key: string,
  schema: Schema.Codec<A, string>
): StoredKey<A> => {
  const decode = Schema.decodeUnknownOption(schema);
  const encode = Schema.encodeSync(schema);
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

export const readNow = <A>(stored: StoredKey<A>): Option.Option<A> =>
  Effect.runSync(stored.read);

export const writeNow = <A>(stored: StoredKey<A>, value: A): boolean =>
  Effect.runSync(
    stored.write(value).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    )
  );

export const removeNow = <A>(stored: StoredKey<A>): boolean =>
  Effect.runSync(
    stored.remove.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    )
  );

export const Text: Schema.Codec<string, string> = Schema.String;

export const Count: Schema.Codec<number, string> = Schema.FiniteFromString;

export const Flag: Schema.Codec<boolean, string> = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform({
      decode: (stored: string) => stored === "1",
      encode: (on: boolean): string => (on ? "1" : "0"),
    })
  )
);
