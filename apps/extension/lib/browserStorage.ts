import { Effect, Layer } from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { browser } from "wxt/browser";

/**
 * A `KeyValueStore` over one of the extension's `browser.storage` areas, which
 * an MV3 service worker can use where it has no `localStorage`. Values are
 * stored as strings, so `KeyValueStore.toSchemaStore` writes JSON to them.
 */
export const makeBrowserStorage = (
  area: () => Pick<typeof browser.storage.local, "get" | "remove" | "set">
): KeyValueStore.KeyValueStore => {
  const attempt = <A>(
    method: string,
    run: () => Promise<A>,
    key?: string
  ): Effect.Effect<A, KeyValueStore.KeyValueStoreError> =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new KeyValueStore.KeyValueStoreError({
          method,
          key,
          message: `browser.storage ${method} failed`,
          cause,
        }),
    });
  const all = attempt("keys", () => area().get(null));
  const keys = Effect.map(all, (items) => Object.keys(items));
  const get = (key: string) =>
    attempt("get", () => area().get(key), key).pipe(
      Effect.map((items) => {
        const value = items[key];
        return typeof value === "string" ? value : undefined;
      })
    );
  return KeyValueStore.make({
    get,
    getUint8Array: (key) =>
      Effect.map(get(key), (value) =>
        value === undefined ? undefined : new TextEncoder().encode(value)
      ),
    set: (key, value) =>
      attempt(
        "set",
        () =>
          area().set({
            [key]:
              typeof value === "string"
                ? value
                : new TextDecoder().decode(value),
          }),
        key
      ),
    remove: (key) => attempt("remove", () => area().remove(key), key),
    clear: Effect.flatMap(keys, (all) =>
      attempt("clear", () => area().remove(all))
    ),
    size: Effect.map(keys, (all) => all.length),
    keys,
  });
};

/** `browser.storage.session`: kept while the browser runs, gone when it closes. */
export const layerSessionStorage: Layer.Layer<KeyValueStore.KeyValueStore> =
  Layer.sync(KeyValueStore.KeyValueStore, () =>
    makeBrowserStorage(() => browser.storage.session)
  );

/** `browser.storage.local`: kept until the extension is removed. */
export const layerLocalStorage: Layer.Layer<KeyValueStore.KeyValueStore> =
  Layer.sync(KeyValueStore.KeyValueStore, () =>
    makeBrowserStorage(() => browser.storage.local)
  );
