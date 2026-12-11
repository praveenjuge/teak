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
import { errors, jwtVerify } from "jose";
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

// Configuration must come from the server, never from request/token claims.
export const verifyWorkosConnectTokenSignature = (
  token: string,
  config: ConnectTokenConfig
): Promise<WorkosConnectPrincipal | null> =>
  verifyConnectToken(token, config, false);

export const verifyWorkosConnectTokenSignatureForRevocation = (
  token: string,
  config: ConnectTokenConfig
): Promise<WorkosRevocationPrincipal | null> =>
  verifyConnectToken(token, config, true);

async function verifyConnectToken(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: false
): Promise<WorkosConnectPrincipal | null>;
async function verifyConnectToken(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: true
): Promise<WorkosRevocationPrincipal | null>;
async function verifyConnectToken(
  token: string,
  config: ConnectTokenConfig,
  allowExpired: boolean
): Promise<WorkosConnectPrincipal | WorkosRevocationPrincipal | null> {
  try {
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
    const options = {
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
    let verified: Awaited<ReturnType<typeof jwtVerify>>;
    try {
      verified = await jwtVerify(token, keys, options);
    } catch (error) {
      if (!(allowExpired && error instanceof errors.JWTExpired)) {
        throw error;
      }
      const expiry = error.payload.exp;
      if (typeof expiry !== "number" || !Number.isFinite(expiry)) {
        return null;
      }
      verified = await jwtVerify(token, keys, {
        ...options,
        currentDate: new Date((expiry - 1) * 1000),
      });
    }
    const { payload } = verified;
    const scopes =
      typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    if (
      payload.aud !== config.audience ||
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
    };
  } catch (error) {
    if (error instanceof JwksUnavailable) {
      config.onUnavailable?.();
    } else if (error instanceof errors.JWTExpired) {
      config.onExpired?.();
    }
    return null;
  }
}
