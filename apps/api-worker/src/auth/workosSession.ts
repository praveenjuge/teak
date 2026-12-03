import {
  parseWorkosApiBase,
  workosIssuer,
} from "@teak/convex/shared/workosApi";
import {
  WORKOS_CLIENT_ID,
  WORKOS_SESSION_ID,
  WORKOS_USER_ID,
} from "@teak/convex/shared/workosIds";
import {
  createRemoteJWKSet,
  errors,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";

/** A verified AuthKit session token's caller. */
export interface WorkosSession {
  emailVerified: boolean;
  sessionId: string;
  workosUserId: string;
}

// One key set per JWKS URL for the isolate's life: jose caches the keys and
// refetches them when a token names a key it hasn't seen.
const keySets = new Map<string, JWTVerifyGetKey>();

/**
 * The AuthKit client's signing keys, from WorkOS or, on a local run, the
 * emulator (`parseWorkosApiBase` allows only a loopback origin besides
 * api.workos.com). The same URL Convex's auth config trusts.
 */
export const workosKeySet = (
  clientId: string,
  apiBaseUrl: string | undefined
): JWTVerifyGetKey => {
  const url = new URL(`/sso/jwks/${clientId}`, parseWorkosApiBase(apiBaseUrl))
    .href;
  let keySet = keySets.get(url);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(url));
    keySets.set(url, keySet);
  }
  return keySet;
};

// Failures that say nothing about the token: WorkOS's keys couldn't be read.
// jose throws its generic code only when the key set's response isn't a 200
// or isn't JSON; every token failure has a code of its own.
const KEY_SET_FAILURES = new Set([
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
  "ERR_JOSE_GENERIC",
]);

/**
 * The caller of an AuthKit session token, or null when the token isn't one:
 * a bad signature, another issuer, expired or without an expiry, or without
 * a WorkOS user and session. The rules Convex's auth config and `securitySessions.ts` apply:
 * RS256 signed by the client's keys, issued by
 * `https://api.workos.com/user_management/<client>`, and no audience check.
 * Throws when WorkOS's keys can't be read, which is not the caller's fault.
 */
export const verifyWorkosSession = async (
  token: string,
  { clientId, keySet }: { clientId: string; keySet: JWTVerifyGetKey }
): Promise<WorkosSession | null> => {
  if (!WORKOS_CLIENT_ID.test(clientId)) {
    throw new Error("WORKOS_CLIENT_ID must be a WorkOS client ID.");
  }
  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
  try {
    ({ payload } = await jwtVerify(token, keySet, {
      algorithms: ["RS256"],
      issuer: workosIssuer(clientId),
      // jose checks expiry only when the claim is there.
      requiredClaims: ["exp"],
    }));
  } catch (error) {
    if (
      error instanceof errors.JOSEError &&
      !KEY_SET_FAILURES.has(error.code)
    ) {
      return null;
    }
    throw error;
  }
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
    workosUserId: sub,
    sessionId: sid,
    // AuthKit's JWT template names it `email_verified`.
    emailVerified: payload.email_verified === true,
  };
};

/** The bearer token of an `Authorization` header, if it has one. */
export const bearerToken = (header: string | undefined): string | null => {
  const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
  return match?.[1] ?? null;
};
