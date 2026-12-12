import { Result } from "effect";
import { unverifiedClaims } from "../auth/jwksCache";

const PRODUCTION_ORIGIN = "https://api.workos.com";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const parseWorkosApiBase = (value: string | undefined): URL => {
  if (!value) {
    return new URL(PRODUCTION_ORIGIN);
  }
  const urlResult = Result.try(() => new URL(value));
  if (Result.isFailure(urlResult)) {
    throw new Error("WORKOS_API_BASE_URL must be a URL.");
  }
  const url: URL = urlResult.success;
  const loopbackEmulator =
    (url.protocol === "http:" || url.protocol === "https:") &&
    LOOPBACK_HOSTS.has(url.hostname);
  if (
    !(url.origin === PRODUCTION_ORIGIN || loopbackEmulator) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      "WORKOS_API_BASE_URL must be https://api.workos.com or a loopback WorkOS emulator origin."
    );
  }
  return url;
};

export const isLoopbackOrigin = (value: string | undefined) => {
  if (!value) {
    return false;
  }
  return Result.try(() => LOOPBACK_HOSTS.has(new URL(value).hostname)).pipe(
    Result.getOrElse(() => false)
  );
};

export const isWorkosProductionApi = (base: URL) =>
  base.origin === PRODUCTION_ORIGIN;

// AuthKit tokens always name api.workos.com as their issuer.
export const workosIssuer = (clientId: string) =>
  `${PRODUCTION_ORIGIN}/user_management/${clientId}`;

/**
 * Whether a token says it's an AuthKit session for `clientId`, unverified:
 * enough to route it, never to trust it.
 */
export const claimsSessionIssuer = (token: string, clientId: string) =>
  unverifiedClaims(token)?.iss === workosIssuer(clientId);
