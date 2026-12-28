/**
 * WorkOS's signing keys and JWT checks, on effect/jose. A key set is read
 * once per JWKS URL and kept for the isolate's life: ten minutes, or until
 * a token names a key the set doesn't have (after a 30-second cooldown, so
 * a forged `kid` can't make Teak refetch on every request). A failed read
 * is not cached.
 *
 * Only read key sets are shared between requests, never a read in flight:
 * a Worker can't finish one request's fetch from another, so requests that
 * miss together each read the set themselves.
 *
 * The cache is Teak's own rather than `Jwks.makeRemote`: that one only
 * takes HTTPS, and a local run reads the WorkOS emulator over loopback HTTP.
 *
 * Both token checks use it: AuthKit sessions (`workosSession.ts`) and WorkOS
 * Connect access tokens (`workosConnectTokens.ts`).
 */
import { Clock, Context, Data, Duration, Effect, Schema } from "effect";
import { Signature } from "effect/crypto";
import { HttpClient } from "effect/http";
import { JoseError, Jwks, Jwt } from "effect/jose";
import { discardBody, vendorHttpClient } from "../../http/safeHttpClient";
import { cryptoContext } from "../../services/crypto";

const KEYS_TIME_TO_LIVE_MS = 10 * 60_000;
const MAX_KEY_SETS = 16;
const REFETCH_COOLDOWN_MS = 30_000;
const FETCH_TIMEOUT = Duration.seconds(5);

export class JwksUnavailable extends Data.TaggedError("JwksUnavailable")<{
  readonly cause: unknown;
  readonly url: string;
}> {
  override get message() {
    return `The signing keys at ${this.url} couldn't be read`;
  }
}

export type KeySet = Jwks.Jwks["Service"];

export type JwtClaims = Readonly<Record<string, unknown>>;

interface CachedKeySet {
  readonly fetchedAt: number;
  readonly keys: KeySet;
}

/** One read of a JWKS URL. */
const readKeySet = Effect.fn("Jwks.read")(function* (
  url: string
): Effect.fn.Return<CachedKeySet, JwksUnavailable, HttpClient.HttpClient> {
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
  const keySet = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Jwks.KeySet)),
    Effect.mapError(unavailable)
  );
  return {
    fetchedAt: yield* Clock.currentTimeMillis,
    keys: yield* Jwks.makeLocal(keySet),
  };
});

const keySets = new Map<string, CachedKeySet>();

export const clearKeySets = () => {
  keySets.clear();
};

const freshKeySet = (url: string) =>
  readKeySet(url).pipe(
    Effect.provide(vendorHttpClient()),
    Effect.tap((read) =>
      Effect.sync(() => {
        if (!keySets.has(url) && keySets.size >= MAX_KEY_SETS) {
          keySets.clear();
        }
        keySets.set(url, read);
      })
    )
  );

/** The set at `url`: the kept one while it's fresh, otherwise a new read. */
const cachedKeySet = (url: string) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => {
    const kept = keySets.get(url);
    return kept && now - kept.fetchedAt < KEYS_TIME_TO_LIVE_MS
      ? Effect.succeed(kept)
      : freshKeySet(url);
  });

const keysUnavailable = (cause: JwksUnavailable) =>
  new JoseError.JoseError({
    reason: new JoseError.KeySetUnavailable({
      description: cause.message,
      cause,
    }),
  });

/** A key set that can't be read at all, for a misconfigured address. */
export const unreadableKeySet = (cause: Error): KeySet =>
  Jwks.Jwks.of({
    resolve: () =>
      Effect.fail(
        new JoseError.JoseError({
          reason: new JoseError.KeySetUnavailable({
            description: cause.message,
            cause,
          }),
        })
      ),
  });

const isKeyNotFound = (error: JoseError.JoseError) =>
  error.reason._tag === "KeyNotFound";

/**
 * The keys at a JWKS URL. A token naming a key the cached set lacks rereads
 * the set once, when the set is older than the cooldown. Fails with
 * `KeyNotFound` when the set has no such key, and with `KeySetUnavailable`
 * (its cause a `JwksUnavailable`) when the set can't be read.
 */
export const remoteKeySet = (url: string): KeySet =>
  Jwks.Jwks.of({
    resolve: (selection) =>
      Effect.gen(function* () {
        const cached = yield* cachedKeySet(url).pipe(
          Effect.mapError(keysUnavailable)
        );
        const now = yield* Clock.currentTimeMillis;
        return yield* cached.keys.resolve(selection).pipe(
          Effect.catchIf(
            (error) =>
              isKeyNotFound(error) &&
              now - cached.fetchedAt > REFETCH_COOLDOWN_MS,
            () =>
              freshKeySet(url).pipe(
                Effect.mapError(keysUnavailable),
                Effect.flatMap((fresh) => fresh.keys.resolve(selection))
              )
          )
        );
      }).pipe(Effect.withSpan("Jwks.key")),
  });

export const localKeySet = (keySet: Jwks.KeySet): Effect.Effect<KeySet> =>
  Jwks.makeLocal(keySet);

export const isKeySetUnavailable = (error: unknown): boolean =>
  error instanceof JoseError.JoseError &&
  error.reason._tag === "KeySetUnavailable";

/** True when the token was signed right but has expired. */
export const isTokenExpired = (error: unknown): boolean =>
  error instanceof JoseError.JoseError &&
  error.reason._tag === "ClaimValidationFailed" &&
  error.reason.claim === "exp" &&
  error.reason.reason === "expired";

const AnyClaims = Schema.Record(Schema.String, Schema.Unknown);

/**
 * Verifies a compact JWT against `keys` with `options` (algorithms,
 * issuer, audience, required claims, clock tolerance): its claims, or
 * effect/jose's `JoseError` saying why not.
 */
export const verifyJwt = (
  token: string,
  keys: KeySet,
  options: Jwt.VerifyWithKeySetOptions
): Effect.Effect<JwtClaims, JoseError.JoseError> =>
  Jwt.verifyWithKeySet(AnyClaims, token, options).pipe(
    Effect.map((verified) => verified.claims),
    Effect.catchTag("SchemaError", (cause) =>
      Effect.fail(
        new JoseError.JoseError({
          reason: new JoseError.InvalidToken({
            description: `The JWT claims are not an object: ${cause.message}`,
          }),
        })
      )
    ),
    Effect.provideService(Jwks.Jwks, keys),
    Effect.provideService(
      Signature.Signature,
      Context.get(cryptoContext, Signature.Signature)
    )
  );

/** A JWT's claims without checking anything, or null when it isn't one. */
export const unverifiedClaims = (token: string): JwtClaims | null =>
  Effect.runSync(
    Jwt.decodeUnverified(token).pipe(
      Effect.map((decoded): JwtClaims | null => decoded.claims),
      Effect.orElseSucceed(() => null)
    )
  );
