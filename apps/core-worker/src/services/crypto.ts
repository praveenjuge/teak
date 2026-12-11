import { Context, Effect, Layer, Option, Scope } from "effect";
import { Digest, Mac, SecureRandom, Signature } from "effect/crypto";
import { Hex } from "effect/encoding";

// Teak's hashing, HMAC signing and randomness, on effect/crypto.
// `cryptoLayer` is in every Worker, vault and cluster runtime. Hashes and
// HMACs are deterministic, so their Effects carry the WebCrypto services
// themselves (one context built synchronously at module load: a resolved
// value, safe to share between requests on Workers) and need nothing.
// Randomness uses a provided SecureRandom when there is one, so tests can
// seed it, and WebCrypto's otherwise. Code that is not on Effect yet runs
// through `runCrypto` / `runCryptoSync`.

export type CryptoServices =
  | Digest.Digest
  | Mac.Mac
  | SecureRandom.SecureRandom
  | Signature.Signature;

export const cryptoLayer: Layer.Layer<CryptoServices> = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

/** The WebCrypto-backed services, built once for the isolate. */
export const cryptoContext = Effect.runSync(
  Layer.buildWithScope(cryptoLayer, Scope.makeUnsafe())
);

/** Runs a crypto Effect for code that is still Promise-based. */
export const runCrypto = <A>(
  effect: Effect.Effect<A, never, CryptoServices>
): Promise<A> =>
  Effect.runPromise(Effect.provideContext(effect, cryptoContext));

/** Runs a synchronous crypto Effect, such as one that only draws randomness. */
export const runCryptoSync = <A>(
  effect: Effect.Effect<A, never, CryptoServices>
): A => Effect.runSync(Effect.provideContext(effect, cryptoContext));

const encoder = new TextEncoder();

const bytesOf = (value: string | ArrayBuffer | Uint8Array): Uint8Array => {
  if (typeof value === "string") {
    return encoder.encode(value);
  }
  return value instanceof Uint8Array ? value : new Uint8Array(value);
};

/** The lowercase hex SHA-256 of a string (UTF-8) or bytes. */
export const sha256Hex = (
  value: string | ArrayBuffer | Uint8Array
): Effect.Effect<string> =>
  Digest.Digest.use((digest) =>
    digest.digestHex(Digest.sha256, bytesOf(value))
  ).pipe(Effect.provideContext(cryptoContext));

// Keys only, never pending imports: Mac caches the imported CryptoKey per
// key object, so reusing the object skips the import next time.
const hmacKeys = new Map<string, Mac.Key<typeof Mac.hmacSha256>>();

const hmacKey = (secret: string) => {
  const cached = hmacKeys.get(secret);
  if (cached) {
    return Effect.succeed(cached);
  }
  return Mac.key(Mac.hmacSha256, encoder.encode(secret)).pipe(
    Effect.orDie,
    Effect.tap((key) =>
      Effect.sync(() => {
        if (hmacKeys.size > 32) {
          hmacKeys.clear();
        }
        hmacKeys.set(secret, key);
      })
    )
  );
};

/** The lowercase hex HMAC-SHA-256 of `message` under `secret`. */
export const hmacSha256Hex = (
  secret: string,
  message: string | Uint8Array
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac;
    const key = yield* hmacKey(secret);
    const tag = yield* Effect.orDie(mac.sign(key, bytesOf(message)));
    return Hex.encode(tag);
  }).pipe(Effect.provideContext(cryptoContext));

/** Checks an HMAC-SHA-256 tag in constant time; a wrong length is false. */
export const verifyHmacSha256 = (
  secret: string,
  tag: Uint8Array,
  message: string | Uint8Array
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac;
    const key = yield* hmacKey(secret);
    return yield* Effect.orDie(mac.verify(key, tag, bytesOf(message)));
  }).pipe(Effect.provideContext(cryptoContext));

const secureRandom: Effect.Effect<SecureRandom.SecureRandom["Service"]> =
  Effect.map(
    Effect.serviceOption(SecureRandom.SecureRandom),
    Option.getOrElse(() =>
      Context.get(cryptoContext, SecureRandom.SecureRandom)
    )
  );

/** `length` lowercase hex characters of secure randomness. */
export const randomHex = (length: number): Effect.Effect<string> =>
  Effect.flatMap(secureRandom, (random) =>
    Effect.map(random.randomBytes(Math.ceil(length / 2)), (bytes) =>
      Hex.encode(bytes).slice(0, length)
    )
  );

/** Secure random bytes. */
export const randomBytes = (size: number): Effect.Effect<Uint8Array> =>
  Effect.flatMap(secureRandom, (random) => random.randomBytes(size));

/** A random UUIDv4 string. */
export const randomUuid: Effect.Effect<string> = Effect.flatMap(
  secureRandom,
  (random) => random.uuidV4()
);

/** A UUIDv4 for synchronous code that cannot run an Effect. */
export const uuidUnsafe = (): string => SecureRandom.uuidV4Unsafe();
