import { Effect } from "effect";
import type { Jwk } from "effect/jose";
import { type KeySet, localKeySet } from "../auth/jwksCache";
import { rsaKeyPair, secondsFromNow, signJwt, type TestClaims } from "./jwtKit";

export const CLIENT_ID = "client_01TEAKAPITEST";
export const ISSUER = `https://api.workos.com/user_management/${CLIENT_ID}`;
export const USER_ID = "user_01TEAKAPITEST";
export const SESSION_ID = "session_01TEAKAPITEST";

/** An AuthKit stand-in: its signing keys, and tokens signed with them. */
export const fakeAuthKit = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { jwk, privateKey } = yield* Effect.promise(() =>
        rsaKeyPair("test")
      );
      const keySet: KeySet = yield* localKeySet({ keys: [jwk] });
      /** `expiresIn` in seconds from now; null leaves `exp` out. */
      const sign = (
        claims: TestClaims = {},
        {
          expiresIn = 300 as number | null,
          issuer = ISSUER,
          key = privateKey as Jwk.PrivateKey,
        } = {}
      ) =>
        signJwt(key, {
          sub: USER_ID,
          sid: SESSION_ID,
          email_verified: true,
          iss: issuer,
          iat: secondsFromNow(0),
          ...(expiresIn === null ? {} : { exp: secondsFromNow(expiresIn) }),
          ...claims,
        });
      return { keySet, sign };
    })
  );
