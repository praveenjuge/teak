import { describe, expect, test } from "bun:test";
import { errors, generateKeyPair, SignJWT } from "jose";
import { runRejectingAsThrown } from "../background/causeMessage";
import { CLIENT_ID, fakeAuthKit, SESSION_ID, USER_ID } from "../test/authKit";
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
): Promise<VerifiedSession | null> =>
  runRejectingAsThrown(checkSessionToken(token, options));
const verifyWorkosSession = async (token: string, options: CheckOptions) =>
  (await verifyWorkosSessionClaims(token, options))?.session ?? null;

const authKit = await fakeAuthKit();
const verify = (token: string, clientId = CLIENT_ID) =>
  verifyWorkosSession(token, { clientId, keySet: authKit.keySet });

describe("verifyWorkosSession", () => {
  test("accepts an AuthKit session token for the client", async () => {
    expect(await verify(await authKit.sign())).toEqual({
      workosUserId: USER_ID,
      sessionId: SESSION_ID,
      emailVerified: true,
    });
  });

  test("passes on every claim of the token", async () => {
    const verified = await verifyWorkosSessionClaims(
      await authKit.sign({ email: "reader@example.com", name: "Reader" }),
      { clientId: CLIENT_ID, keySet: authKit.keySet }
    );
    expect(verified?.claims).toMatchObject({
      email: "reader@example.com",
      name: "Reader",
      sub: USER_ID,
      sid: SESSION_ID,
    });
  });

  test("reports an unverified email without refusing the session", async () => {
    const token = await authKit.sign({ email_verified: false });
    expect((await verify(token))?.emailVerified).toBe(false);
  });

  test("refuses a token another client or issuer made", async () => {
    const otherClient = await authKit.sign(
      {},
      { issuer: "https://api.workos.com/user_management/client_01OTHER" }
    );
    const connect = await authKit.sign(
      {},
      { issuer: "https://teak.authkit.app" }
    );
    expect(await verify(otherClient)).toBeNull();
    expect(await verify(connect)).toBeNull();
  });

  test("refuses an expired token, or one that never expires", async () => {
    expect(
      await verify(await authKit.sign({}, { expiresIn: "-1s" }))
    ).toBeNull();
    expect(
      await verify(await authKit.sign({}, { expiresIn: null }))
    ).toBeNull();
  });

  test("refuses a token signed with another key", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    expect(
      await verify(await authKit.sign({}, { key: privateKey }))
    ).toBeNull();
  });

  test("refuses a token signed with a shared secret", async () => {
    const token = await new SignJWT({ sub: USER_ID, sid: SESSION_ID })
      .setProtectedHeader({ alg: "HS256", kid: "test" })
      .setIssuer(`https://api.workos.com/user_management/${CLIENT_ID}`)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("a shared secret of enough length"));
    expect(await verify(token)).toBeNull();
  });

  test("refuses a token without a WorkOS user and session", async () => {
    expect(await verify(await authKit.sign({ sub: "teak_123" }))).toBeNull();
    expect(await verify(await authKit.sign({ sid: undefined }))).toBeNull();
    expect(await verify(await authKit.sign({ sid: "sess_1" }))).toBeNull();
  });

  test("refuses junk", async () => {
    expect(await verify("aaa.bbb.ccc")).toBeNull();
    expect(await verify("")).toBeNull();
  });

  test("throws when the client ID isn't one", async () => {
    expect(verify(await authKit.sign(), "teak")).rejects.toThrow(
      "WORKOS_CLIENT_ID"
    );
  });

  test("throws when WorkOS's keys can't be read", async () => {
    const token = await authKit.sign();
    // A timeout, and jose's generic error for a non-200 or non-JSON answer.
    for (const failure of [
      new errors.JWKSTimeout("request timed out"),
      new errors.JOSEError(
        "Expected 200 OK from the JSON Web Key Set HTTP response"
      ),
      new TypeError("fetch failed"),
    ]) {
      const keySet = () => Promise.reject(failure);
      const thrown = await verifyWorkosSession(token, {
        clientId: CLIENT_ID,
        keySet,
      }).catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(KeySetUnavailable);
      expect((thrown as Error).cause).toBe(failure);
    }
  });

  test("refuses a token that names a key WorkOS doesn't have", async () => {
    const token = await new SignJWT({ sub: USER_ID, sid: SESSION_ID })
      .setProtectedHeader({ alg: "RS256", kid: "retired" })
      .setIssuer(`https://api.workos.com/user_management/${CLIENT_ID}`)
      .setExpirationTime("5m")
      .sign((await generateKeyPair("RS256")).privateKey);
    expect(await verify(token)).toBeNull();
  });
});

describe("bearerToken", () => {
  test("reads the token from an Authorization header", () => {
    expect(bearerToken("Bearer a.b.c")).toBe("a.b.c");
    expect(bearerToken("bearer a.b.c")).toBe("a.b.c");
  });

  test("finds none in other headers", () => {
    expect(bearerToken(undefined)).toBeNull();
    expect(bearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
  });
});
