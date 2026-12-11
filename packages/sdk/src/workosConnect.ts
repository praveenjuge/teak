import type { AuthDiscovery } from "./authDiscovery";
import {
  connectOwnerId,
  connectTokens,
  disconnectGrant,
  pkceChallenge,
} from "./connectEffects";
import { apiResource, base64Url } from "./connectEncoding";
import { foreign, runOAuth } from "./oauthHttp";

export const WORKOS_CONNECT_SCOPE = "openid profile email offline_access";

export const randomBase64Url = (byteLength: number): string =>
  base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));

// RFC 7636 S256: BASE64URL(SHA256(ASCII(code_verifier))).
export const createPkceChallenge = (verifier: string): Promise<string> =>
  runOAuth(pkceChallenge(verifier));

export const createConnectAuthorizeUrl = (
  auth: AuthDiscovery,
  params: {
    clientId: string;
    codeChallenge: string;
    redirectUri: string;
    state: string;
  }
): URL => {
  const url = new URL(auth.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("resource", apiResource(auth));
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("scope", WORKOS_CONNECT_SCOPE);
  url.searchParams.set("state", params.state);
  return url;
};

export interface ConnectTokens {
  accessToken: string;
  expiresAt: number;
  // Seconds, as issued; expiresAt is derived from it at receipt.
  expiresIn: number;
  refreshToken: string;
}

// refresh_token_rejected: WorkOS proved the refresh credential is dead.
// client_rejected: WorkOS rejected this client, not necessarily its grant.
// rejected: any other 400/401. failed: any other non-2xx response.
// invalid_response: a 2xx response without a usable token set.
export type ConnectTokenResult =
  | { ok: true; tokens: ConnectTokens }
  | {
      ok: false;
      reason:
        | "refresh_token_rejected"
        | "client_rejected"
        | "rejected"
        | "failed"
        | "invalid_response";
      status: number;
    };

/** The Promise form of {@link connectTokens}. */
export const requestConnectTokens = (
  auth: AuthDiscovery,
  options: {
    clientId: string;
    grant: Record<string, string>;
    local?: boolean;
  }
): Promise<ConnectTokenResult> => runOAuth(connectTokens(auth, options));

/** The Promise form of {@link disconnectGrant}. */
export const disconnectConnectGrant = (
  apiUrl: string,
  accessToken: string,
  options: {
    local?: boolean;
    refreshAccessToken?: () => Promise<string | null>;
  } = {}
): Promise<"disconnected" | "unconfirmed" | "refresh_rejected"> => {
  const { refreshAccessToken } = options;
  return runOAuth(
    disconnectGrant(apiUrl, accessToken, {
      local: options.local,
      refreshAccessToken: refreshAccessToken
        ? foreign(refreshAccessToken)
        : undefined,
    })
  );
};

/** The Promise form of {@link connectOwnerId}. */
export const fetchConnectOwnerId = (
  apiUrl: string,
  accessToken: string,
  options: { local?: boolean } = {}
): Promise<string | null> =>
  runOAuth(connectOwnerId(apiUrl, accessToken, options));
