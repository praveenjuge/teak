import { Effect, Layer, Redacted, Schema } from "effect";
import { Mac, SecureRandom, Signature } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { JoseError, Jwk, Jwks, Jwt } from "effect/jose";
import type { KeySet } from "../auth/jwksCache";

// Test-only RS256 keys and tokens on effect/jose, as WorkOS signs them.

const signing = Signature.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

const run = <A, E>(effect: Effect.Effect<A, E, Signature.Signature>) =>
  Effect.runPromise(Effect.provide(effect, signing));

export type TestClaims = Record<string, unknown>;

export interface TestKeyPair {
  /** The public JWK, with `kid`, `alg` and `use`, as a JWKS lists it. */
  readonly jwk: Jwk.PublicJwk;
  readonly privateKey: Jwk.PrivateKey;
}

/** A fresh RS256 key pair named `kid`. */
export const rsaKeyPair = (kid: string): Promise<TestKeyPair> =>
  run(
    Effect.gen(function* () {
      const pair = yield* Jwk.generateKeyPair({ algorithm: "RS256", kid });
      const privateKey = yield* Jwk.importPrivate(pair.privateKey, "RS256");
      return {
        jwk: { ...pair.publicKey, alg: "RS256", use: "sig" } as Jwk.PublicJwk,
        privateKey,
      };
    })
  );

const Claims = Schema.Record(Schema.String, Schema.Unknown);

/** Signs `claims` (undefined values dropped) with `key`. */
export const signJwt = (key: Jwk.PrivateKey, claims: TestClaims) =>
  run(
    Jwt.sign(
      Claims,
      Object.fromEntries(
        Object.entries(claims).filter(([, value]) => value !== undefined)
      ),
      key
    ).pipe(Effect.map(Redacted.value))
  );

/** Unix seconds `offset` seconds from now. */
export const secondsFromNow = (offset: number) =>
  Math.floor(Date.now() / 1000) + offset;

/** Signs `claims` with a shared HMAC secret (HS256), as WorkOS never does. */
export const signHs256Jwt = (secret: string, claims: TestClaims) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const key = yield* Jwk.importSecret(
        Redacted.make({
          kty: "oct" as const,
          k: Base64Url.encode(new TextEncoder().encode(secret)),
        }),
        "HS256"
      );
      const token = yield* Jwt.sign(Claims, claims, key);
      return Redacted.value(token);
    }).pipe(
      Effect.provide(
        Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
      )
    )
  );

/** A key set whose keys can't be read, failing as `remoteKeySet` does. */
export const unreadableKeySet = (cause: unknown): KeySet =>
  Jwks.Jwks.of({
    resolve: () =>
      Effect.fail(
        new JoseError.JoseError({
          reason: new JoseError.KeySetUnavailable({
            description: "The signing keys couldn't be read",
            cause,
          }),
        })
      ),
  });
