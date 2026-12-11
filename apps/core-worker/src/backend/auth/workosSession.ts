import {
  WORKOS_CLIENT_ID,
  WORKOS_SESSION_ID,
  WORKOS_USER_ID,
} from "@teak/shared/workosIds";
import { Data, Effect } from "effect";
import { parseWorkosApiBase, workosIssuer } from "../workos/workosApi";
import {
  isKeySetUnavailable,
  type JwtClaims,
  type KeySet,
  remoteKeySet,
  verifyJwt,
} from "./jwksCache";

/** A verified AuthKit session token's caller. */
export interface WorkosSession {
  emailVerified: boolean;
  sessionId: string;
  workosUserId: string;
}

/** A verified session and every claim of its token. */
export interface VerifiedSession {
  claims: JwtClaims;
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
): KeySet =>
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

/** AuthKit's signing keys couldn't be read, so no session can be checked. */
export class SessionCheckUnavailable extends Data.TaggedError(
  "SessionCheckUnavailable"
)<{ cause: unknown }> {}

interface SessionCheckOptions {
  clientId: string;
  keySet: KeySet;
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
  const claims = yield* verifyJwt(token, keySet, {
    algorithms: ["RS256"],
    issuer: workosIssuer(clientId),
    // Expiry is checked only when the claim is there.
    requiredClaims: ["exp"],
  }).pipe(
    Effect.catch((error) =>
      isKeySetUnavailable(error)
        ? Effect.fail(
            new SessionCheckUnavailable({
              cause: new KeySetUnavailable(error.cause ?? error),
            })
          )
        : Effect.succeed(null)
    )
  );
  if (!claims) {
    return null;
  }
  const { sid, sub } = claims;
  if (
    typeof sub !== "string" ||
    !WORKOS_USER_ID.test(sub) ||
    typeof sid !== "string" ||
    !WORKOS_SESSION_ID.test(sid)
  ) {
    return null;
  }
  return {
    claims,
    session: {
      workosUserId: sub,
      sessionId: sid,
      // AuthKit's JWT template names it `email_verified`.
      emailVerified: claims.email_verified === true,
    },
  };
});

/** The bearer token of an `Authorization` header, if it has one. */
export const bearerToken = (header: string | undefined): string | null => {
  const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
  return match?.[1] ?? null;
};
