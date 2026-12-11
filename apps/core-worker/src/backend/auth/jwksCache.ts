/**
 * WorkOS's signing keys, read once per JWKS URL and kept in an Effect
 * `Cache` for the isolate's life: ten minutes, or until a token names a key
 * the set doesn't have (after a 30-second cooldown, so a forged `kid` can't
 * make Teak refetch on every request). A failed read is not cached.
 *
 * Both token checks use it: AuthKit sessions (`workosSession.ts`) and WorkOS
 * Connect access tokens (`workosConnectTokens.ts`).
 */
import { Cache, Data, Duration, Effect, Exit, Schema } from "effect";
import { HttpClient } from "effect/http";
import {
  createLocalJWKSet,
  errors,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";
import { discardBody, vendorHttpClient } from "../../http/safeHttpClient";

const KEYS_TIME_TO_LIVE = Duration.minutes(10);
const REFETCH_COOLDOWN_MS = 30_000;
const FETCH_TIMEOUT = Duration.seconds(5);

/** The keys couldn't be read: not the token's fault. */
export class JwksUnavailable extends Data.TaggedError("JwksUnavailable")<{
  readonly cause: unknown;
  readonly url: string;
}> {
  override get message() {
    return `The signing keys at ${this.url} couldn't be read`;
  }
}

const JsonWebKeySetSchema = Schema.Struct({
  keys: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

interface KeySet {
  readonly fetchedAt: number;
  readonly getKey: JWTVerifyGetKey;
}

/** One read of a JWKS URL. */
const readKeySet = Effect.fn("Jwks.read")(function* (
  url: string
): Effect.fn.Return<KeySet, JwksUnavailable, HttpClient.HttpClient> {
  const client = yield* HttpClient.HttpClient;
  const unavailable = (cause: unknown) => new JwksUnavailable({ cause, url });
  const response = yield* client
    .get(url, { headers: { accept: "application/json" } })
    .pipe(
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () => Effect.fail(unavailable("timeout")),
      }),
      Effect.mapError((error) =>
        error instanceof JwksUnavailable ? error : unavailable(error)
      )
    );
  if (response.status < 200 || response.status >= 300) {
    yield* discardBody(response);
    return yield* unavailable(`status_${response.status}`);
  }
  const jwks = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(JsonWebKeySetSchema)),
    Effect.mapError(unavailable)
  );
  const keySet: KeySet = {
    fetchedAt: Date.now(),
    getKey: createLocalJWKSet(jwks as unknown as JSONWebKeySet),
  };
  return keySet;
});

let keySets: Cache.Cache<string, KeySet, JwksUnavailable> | undefined;

/** The isolate's cache, made on first use. */
const keySetCache = () => {
  keySets ??= Effect.runSync(
    Cache.makeWith(
      (url: string) => readKeySet(url).pipe(Effect.provide(vendorHttpClient())),
      {
        capacity: 16,
        timeToLive: (exit) =>
          Exit.isSuccess(exit) ? KEYS_TIME_TO_LIVE : Duration.zero,
      }
    )
  );
  return keySets;
};

/** Forgets every cached key set (tests). */
export const clearKeySets = () => {
  keySets = undefined;
};

const keyFrom = (
  keySet: KeySet,
  ...args: Parameters<JWTVerifyGetKey>
): Effect.Effect<Awaited<ReturnType<JWTVerifyGetKey>>, unknown> =>
  Effect.tryPromise({
    try: async () => await keySet.getKey(...args),
    catch: (error) => error,
  });

/**
 * The key a token's header names. A token naming a key the cached set
 * lacks rereads the set once, when the set is older than the cooldown.
 * Fails with jose's own error when the set has no such key, and with
 * `JwksUnavailable` when the set can't be read.
 */
export const jwksKey = Effect.fn("Jwks.key")(function* (
  url: string,
  ...args: Parameters<JWTVerifyGetKey>
) {
  const cache = keySetCache();
  const keySet = yield* Cache.get(cache, url);
  return yield* keyFrom(keySet, ...args).pipe(
    Effect.catchIf(
      (error) =>
        error instanceof errors.JWKSNoMatchingKey &&
        Date.now() - keySet.fetchedAt > REFETCH_COOLDOWN_MS,
      () =>
        Cache.invalidate(cache, url).pipe(
          Effect.andThen(Cache.get(cache, url)),
          Effect.flatMap((fresh) => keyFrom(fresh, ...args))
        )
    )
  );
});

/** The keys at a JWKS URL, as the key lookup `jwtVerify` takes. */
export const remoteKeySet =
  (url: string): JWTVerifyGetKey =>
  (...args) =>
    Effect.runPromise(jwksKey(url, ...args));
