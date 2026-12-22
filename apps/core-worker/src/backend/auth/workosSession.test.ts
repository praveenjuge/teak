import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { JoseError, Jwks } from "effect/jose";
import { failureText } from "../../test/effects";
import { runRejectingAsThrown } from "../background/causeMessage";
import { CLIENT_ID, fakeAuthKit, SESSION_ID, USER_ID } from "../test/authKit";
import {
  rsaKeyPair,
  secondsFromNow,
  signHs256Jwt,
  signJwt,
} from "../test/jwtKit";
import { JwksUnavailable } from "./jwksCache";
import {
  bearerToken,
  checkSessionToken,
  KeySetUnavailable,
  type VerifiedSession,
} from "./workosSession";

type CheckOptions = Parameters<typeof checkSessionToken>[1];
const verifyWorkosSessionClaims = (
  token: string,
  options: CheckOptions
): Effect.Effect<VerifiedSession | null, unknown> =>
  Effect.promise(() => runRejectingAsThrown(checkSessionToken(token, options)));
const verifyWorkosSession = Effect.fnUntraced(function* (
  token: string,
  options: CheckOptions
) {
  return (yield* verifyWorkosSessionClaims(token, options))?.session ?? null;
});

const authKit = await Effect.runPromise(fakeAuthKit());
const verify = (token: string, clientId = CLIENT_ID) =>
  verifyWorkosSession(token, { clientId, keySet: authKit.keySet });

describe("verifyWorkosSession", () => {
  it.live("accepts an AuthKit session token for the client", () =>
    Effect.gen(function* () {
      expect(
        yield* verify(yield* Effect.promise(() => authKit.sign()))
      ).toEqual({
        workosUserId: USER_ID,
        sessionId: SESSION_ID,
        emailVerified: true,
      });
    })
  );

  it.live("passes on every claim of the token", () =>
    Effect.gen(function* () {
      const verified = yield* verifyWorkosSessionClaims(
        yield* Effect.promise(() =>
          authKit.sign({ email: "reader@example.com", name: "Reader" })
        ),
        { clientId: CLIENT_ID, keySet: authKit.keySet }
      );
      expect(verified?.claims).toMatchObject({
        email: "reader@example.com",
        name: "Reader",
        sub: USER_ID,
        sid: SESSION_ID,
      });
    })
  );

  it.live("reports an unverified email without refusing the session", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() =>
        authKit.sign({ email_verified: false })
      );
      expect((yield* verify(token))?.emailVerified).toBe(false);
    })
  );

  it.live("refuses a token another client or issuer made", () =>
    Effect.gen(function* () {
      const otherClient = yield* Effect.promise(() =>
        authKit.sign(
          {},
          { issuer: "https://api.workos.com/user_management/client_01OTHER" }
        )
      );
      const connect = yield* Effect.promise(() =>
        authKit.sign({}, { issuer: "https://teak.authkit.app" })
      );
      expect(yield* verify(otherClient)).toBeNull();
      expect(yield* verify(connect)).toBeNull();
    })
  );

  it.live("refuses an expired token, or one that never expires", () =>
    Effect.gen(function* () {
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({}, { expiresIn: -1 }))
        )
      ).toBeNull();
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({}, { expiresIn: null }))
        )
      ).toBeNull();
    })
  );

  it.live("refuses a token signed with another key", () =>
    Effect.gen(function* () {
      const { privateKey } = yield* rsaKeyPair("test");
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({}, { key: privateKey }))
        )
      ).toBeNull();
    })
  );

  it.live("refuses a token signed with a shared secret", () =>
    Effect.gen(function* () {
      const token = yield* signHs256Jwt("a shared secret of enough length", {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: `https://api.workos.com/user_management/${CLIENT_ID}`,
        exp: secondsFromNow(300),
      });
      expect(yield* verify(token)).toBeNull();
    })
  );

  it.live("refuses a token without a WorkOS user and session", () =>
    Effect.gen(function* () {
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({ sub: "teak_123" }))
        )
      ).toBeNull();
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({ sid: undefined }))
        )
      ).toBeNull();
      expect(
        yield* verify(
          yield* Effect.promise(() => authKit.sign({ sid: "sess_1" }))
        )
      ).toBeNull();
    })
  );

  it.live("refuses junk", () =>
    Effect.gen(function* () {
      expect(yield* verify("aaa.bbb.ccc")).toBeNull();
      expect(yield* verify("")).toBeNull();
    })
  );

  it.live("throws when the client ID isn't one", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(
          verify(yield* Effect.promise(() => authKit.sign()), "teak")
        )
      ).toContain("WORKOS_CLIENT_ID");
    })
  );

  it.live("throws when WorkOS's keys can't be read", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => authKit.sign());
      const failure = new JwksUnavailable({
        cause: "status_503",
        url: "https://api.workos.com/sso/jwks/x",
      });
      const keySet = Jwks.Jwks.of({
        resolve: () =>
          Effect.fail(
            new JoseError.JoseError({
              reason: new JoseError.KeySetUnavailable({
                description: failure.message,
                cause: failure,
              }),
            })
          ),
      });
      const thrown = yield* Effect.promise(() =>
        Effect.runPromise(
          verifyWorkosSession(token, {
            clientId: CLIENT_ID,
            keySet,
          })
        ).catch((error: unknown) => error)
      );
      expect(thrown).toBeInstanceOf(KeySetUnavailable);
      expect((thrown as Error).cause).toBe(failure);
    })
  );

  it.live("refuses a token that names a key WorkOS doesn't have", () =>
    Effect.gen(function* () {
      const retired = yield* rsaKeyPair("retired");
      const token = yield* signJwt(retired.privateKey, {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: `https://api.workos.com/user_management/${CLIENT_ID}`,
        exp: secondsFromNow(300),
      });
      expect(yield* verify(token)).toBeNull();
    })
  );
});

describe("bearerToken", () => {
  it("reads the token from an Authorization header", () => {
    expect(bearerToken("Bearer a.b.c")).toBe("a.b.c");
    expect(bearerToken("bearer a.b.c")).toBe("a.b.c");
  });

  it("finds none in other headers", () => {
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
  });
});
