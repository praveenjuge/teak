// WorkOS Connect (OAuth) access tokens, checked against the issuer's keys
// with every claim Teak requires, so the backend and the Core Worker's edge
// (both in apps/core-worker) check them alike.

import { looksLikeAccessToken } from "@teak/shared/bearer";
import { isWorkosIssuer } from "@teak/shared/oauthUrl";
import {
  CONNECT_CONSENT_ID,
  WORKOS_CLIENT_ID,
  WORKOS_USER_ID,
} from "@teak/shared/workosIds";
import { Effect } from "effect";
import { errors, type JWTVerifyOptions, jwtVerify } from "jose";
import { JwksUnavailable, remoteKeySet } from "./jwksCache";

export type WorkosResource = "api" | "mcp";

export interface WorkosConnectPrincipal {
  clientId: string;
  consentId: string;
  workosUserId: string;
}

export interface WorkosRevocationPrincipal extends WorkosConnectPrincipal {
  tokenExpiresAt: number;
}

interface ConnectTokenConfig {
  audience: string;
  issuer: string;
}

interface ConnectTokenCallbacks extends ConnectTokenConfig {
  onExpired?: () => void;
  onUnavailable?: () => void;
}

const REQUIRED_SCOPES = ["openid", "profile", "email"];

function validClientId(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) {
    return false;
  }
  if (WORKOS_CLIENT_ID.test(value)) {
    return true;
  }
  // CIMD identifies the client by its metadata document URL. This URL is never fetched.
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      value.startsWith("https://") &&
      !/\s/.test(value)
    );
  } catch {
    return false;
  }
}

const CLOCK_TOLERANCE_SECONDS = 60;
// WorkOS signs access tokens for 15 minutes (the AuthKit app's access token
// expiry). A token that claims to live longer is not one it issued.
const MAX_TOKEN_LIFETIME_SECONDS = 900;

/** Why a Connect token was refused: not signed right, expired, or keys unreadable. */
export type ConnectTokenRefusal = "invalid" | "expired" | "jwks_unavailable";

/** A Connect token's principal, or why it was refused. */
export type ConnectTokenCheck<P> =
  | { status: "ok"; principal: P }
  | { status: "refused"; reason: ConnectTokenRefusal };

/**
 * A Connect access token checked against the issuer's keys for `audience`:
 * its principal, or why it was refused. Never fails. Configuration must
 * come from the server, never from request or token claims.
 */
export const connectTokenPrincipal = (
  token: string,
  config: ConnectTokenConfig
): Effect.Effect<ConnectTokenCheck<WorkosConnectPrincipal>> =>
  connectTokenCheck(token, config, false);

/** `connectTokenPrincipal` that also takes an expired token, for revoking it. */
export const revocableConnectTokenPrincipal = (
  token: string,
  config: ConnectTokenConfig
): Effect.Effect<ConnectTokenCheck<WorkosRevocationPrincipal>> =>
  connectTokenCheck(token, config, true);

/** `connectTokenPrincipal` as a Promise, calling back on why it refused. */
export const verifyWorkosConnectTokenSignature = (
  token: string,
  config: ConnectTokenCallbacks
): Promise<WorkosConnectPrincipal | null> =>
  Effect.runPromise(
    withCallbacks(connectTokenPrincipal(token, config), config)
  );

/** `revocableConnectTokenPrincipal` as a Promise, calling back on refusal. */
export const verifyWorkosConnectTokenSignatureForRevocation = (
  token: string,
  config: ConnectTokenCallbacks
): Promise<WorkosRevocationPrincipal | null> =>
  Effect.runPromise(
    withCallbacks(revocableConnectTokenPrincipal(token, config), config)
  );

const withCallbacks = <P>(
  check: Effect.Effect<ConnectTokenCheck<P>>,
  config: ConnectTokenCallbacks
): Effect.Effect<P | null> =>
  Effect.map(check, (checked) => {
    if (checked.status === "ok") {
      return checked.principal;
    }
    if (checked.reason === "jwks_unavailable") {
      config.onUnavailable?.();
    } else if (checked.reason === "expired") {
      config.onExpired?.();
    }
    return null;
  });

type Payload = Awaited<ReturnType<typeof jwtVerify>>["payload"];

const verifyWith = (
  token: string,
  keys: ReturnType<typeof remoteKeySet>,
  options: JWTVerifyOptions
) =>
  Effect.tryPromise({
    try: () => jwtVerify(token, keys, options),
    catch: (error): unknown => error,
  });

const refusalOf = (error: unknown): ConnectTokenRefusal => {
  if (error instanceof JwksUnavailable) {
    return "jwks_unavailable";
  }
  return error instanceof errors.JWTExpired ? "expired" : "invalid";
};

function connectTokenCheck(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: false
): Effect.Effect<ConnectTokenCheck<WorkosConnectPrincipal>>;
function connectTokenCheck(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: true
): Effect.Effect<ConnectTokenCheck<WorkosRevocationPrincipal>>;
function connectTokenCheck(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: boolean
): Effect.Effect<
  ConnectTokenCheck<WorkosConnectPrincipal | WorkosRevocationPrincipal>
> {
  return Effect.gen(function* () {
    if (
      !(
        isWorkosIssuer(config.issuer) &&
        config.audience &&
        looksLikeAccessToken(token)
      )
    ) {
      return null;
    }
    const keys = remoteKeySet(new URL("/oauth2/jwks", config.issuer).href);
    const options: JWTVerifyOptions = {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ["RS256"],
      requiredClaims: [
        "sub",
        "aud",
        "iss",
        "exp",
        "iat",
        "sid",
        "client_id",
        "scope",
      ],
    };
    const { payload } = yield* verifyWith(token, keys, options).pipe(
      Effect.catchIf(
        (error) => allowExpired && error instanceof errors.JWTExpired,
        (error) => {
          const expiry = (error as errors.JWTExpired).payload.exp;
          return typeof expiry === "number" && Number.isFinite(expiry)
            ? verifyWith(token, keys, {
                ...options,
                currentDate: new Date((expiry - 1) * 1000),
              })
            : Effect.fail(new errors.JWTInvalid("expired_without_expiry"));
        }
      )
    );
    return principalOf(payload, config.audience, allowExpired);
  }).pipe(
    Effect.map(
      (
        principal
      ): ConnectTokenCheck<
        WorkosConnectPrincipal | WorkosRevocationPrincipal
      > =>
        principal
          ? { status: "ok", principal }
          : { status: "refused", reason: "invalid" }
    ),
    Effect.catch((error) =>
      Effect.succeed({
        status: "refused" as const,
        reason: refusalOf(error),
      })
    ),
    Effect.catchDefect(() =>
      Effect.succeed({ status: "refused" as const, reason: "invalid" as const })
    ),
    Effect.withSpan("auth.connectToken")
  );
}

/** The principal of verified claims, or null when a claim isn't Connect's. */
const principalOf = (
  payload: Payload,
  audience: string,
  allowExpired: boolean
): WorkosConnectPrincipal | WorkosRevocationPrincipal | null => {
  const scopes =
    typeof payload.scope === "string" ? payload.scope.split(" ") : [];
  if (
    payload.aud !== audience ||
    typeof payload.sub !== "string" ||
    !WORKOS_USER_ID.test(payload.sub) ||
    typeof payload.sid !== "string" ||
    !CONNECT_CONSENT_ID.test(payload.sid) ||
    !validClientId(payload.client_id) ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > MAX_TOKEN_LIFETIME_SECONDS ||
    payload.iat > Math.floor(Date.now() / 1000) + CLOCK_TOLERANCE_SECONDS ||
    typeof payload.scope !== "string" ||
    !REQUIRED_SCOPES.every((scope) => scopes.includes(scope))
  ) {
    return null;
  }
  return {
    ...(allowExpired ? { tokenExpiresAt: payload.exp } : {}),
    workosUserId: payload.sub,
    consentId: payload.sid,
    clientId: payload.client_id,
  } as WorkosConnectPrincipal | WorkosRevocationPrincipal;
};
