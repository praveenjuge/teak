import {
  WORKOS_CLIENT_ID,
  WORKOS_SESSION_ID,
  WORKOS_USER_ID,
} from "@teak/shared/workosIds";
import { Data, Effect } from "effect";
import { errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import { runRejectingAsThrown } from "../background/causeMessage";
import { parseWorkosApiBase, workosIssuer } from "../workos/workosApi";
import { remoteKeySet } from "./jwksCache";

/** A verified AuthKit session token's caller. */
export interface WorkosSession {
  emailVerified: boolean;
  sessionId: string;
  workosUserId: string;
}

/** A verified session and every claim of its token. */
export interface VerifiedSession {
  claims: JWTPayload;
  session: WorkosSession;
}

/**
 * The AuthKit client's signing keys, from WorkOS or, on a local run, the
 * emulator (`parseWorkosApiBase` allows only a loopback origin besides
 * api.workos.com). Read through the isolate's JWKS cache (`jwksCache.ts`).
 */
export const workosKeySet = (
  clientId: string,
  apiBaseUrl: string | undefined
): JWTVerifyGetKey =>
  remoteKeySet(
    new URL(`/sso/jwks/${clientId}`, parseWorkosApiBase(apiBaseUrl)).href
  );

/** WorkOS's signing keys couldn't be read: not the caller's fault. */
export class KeySetUnavailable extends Error {
  constructor(cause: unknown) {
    super("WorkOS's signing keys couldn't be read", { cause });
    this.name = "KeySetUnavailable";
  }
}

// What the key set throws when it was read and the token names no key in it.
const TOKEN_KEY_FAILURES = new Set([
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
]);

// Tells the two apart by the step that failed: anything else the key set
// throws (a timeout, a non-200 or non-JSON answer, a network error) means the
// keys couldn't be read, whatever its code.
const readingKeys =
  (keySet: JWTVerifyGetKey): JWTVerifyGetKey =>
  async (...args) => {
    try {
      return await keySet(...args);
    } catch (error) {
      if (
        error instanceof errors.JOSEError &&
        TOKEN_KEY_FAILURES.has(error.code)
      ) {
        throw error;
      }
      throw new KeySetUnavailable(error);
    }
  };

/** AuthKit's signing keys couldn't be read, so no session can be checked. */
export class SessionCheckUnavailable extends Data.TaggedError(
  "SessionCheckUnavailable"
)<{ cause: unknown }> {}

interface SessionCheckOptions {
  clientId: string;
  keySet: JWTVerifyGetKey;
}

/**
 * The caller of an AuthKit session token and every claim of it, or null
 * when the token isn't one: a bad signature, another issuer, expired or
 * without an expiry, or without a WorkOS user and session. The rules:
 * RS256 signed by the client's keys, issued by
 * `https://api.workos.com/user_management/<client>`, and no audience check.
 * Fails with `SessionCheckUnavailable` when WorkOS's keys can't be read
 * (its cause a `KeySetUnavailable`), which is not the caller's fault.
 */
export const checkSessionToken = Effect.fn("auth.checkSessionToken")(function* (
  token: string,
  { clientId, keySet }: SessionCheckOptions
): Effect.fn.Return<VerifiedSession | null, SessionCheckUnavailable> {
  if (!WORKOS_CLIENT_ID.test(clientId)) {
    return yield* new SessionCheckUnavailable({
      cause: new Error("WORKOS_CLIENT_ID must be a WorkOS client ID."),
    });
  }
  const verified = yield* Effect.tryPromise({
    try: () =>
      jwtVerify(token, readingKeys(keySet), {
        algorithms: ["RS256"],
        issuer: workosIssuer(clientId),
        // jose checks expiry only when the claim is there.
        requiredClaims: ["exp"],
      }),
    catch: (cause) =>
      cause instanceof errors.JOSEError
        ? null
        : new SessionCheckUnavailable({ cause }),
  }).pipe(
    Effect.catch((failed) =>
      failed === null ? Effect.succeed(null) : Effect.fail(failed)
    )
  );
  if (!verified) {
    return null;
  }
  const { payload } = verified;
  const { sid, sub } = payload;
  if (
    typeof sub !== "string" ||
    !WORKOS_USER_ID.test(sub) ||
    typeof sid !== "string" ||
    !WORKOS_SESSION_ID.test(sid)
  ) {
    return null;
  }
  return {
    claims: payload,
    session: {
      workosUserId: sub,
      sessionId: sid,
      // AuthKit's JWT template names it `email_verified`.
      emailVerified: payload.email_verified === true,
    },
  };
});

/**
 * `checkSessionToken` as a Promise: null for a token that doesn't verify,
 * and rejects with `KeySetUnavailable` when the keys can't be read.
 */
export const verifyWorkosSessionClaims = (
  token: string,
  options: SessionCheckOptions
): Promise<VerifiedSession | null> =>
  runRejectingAsThrown(checkSessionToken(token, options));

/** `verifyWorkosSessionClaims`'s session alone. */
export const verifyWorkosSession = async (
  token: string,
  options: SessionCheckOptions
): Promise<WorkosSession | null> =>
  (await verifyWorkosSessionClaims(token, options))?.session ?? null;

/** The bearer token of an `Authorization` header, if it has one. */
export const bearerToken = (header: string | undefined): string | null => {
  const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
  return match?.[1] ?? null;
};
