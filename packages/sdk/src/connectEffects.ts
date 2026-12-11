import { Effect } from "effect";
import { type AuthDiscovery, validateOAuthUrl } from "./authDiscovery";
import { apiResource, base64Url } from "./connectEncoding";
import {
  foreign,
  type OAuthForeignFailure,
  OAuthInvalid,
  type OAuthTimedOut,
  oauthFetch,
  readObject,
} from "./oauthHttp";
import type { ConnectTokenResult } from "./workosConnect";

// WorkOS Connect's token requests and Teak's account check and disconnect
// as Effects; workosConnect.ts holds their Promise forms.

/** Why a Connect request couldn't be sent or read. */
export type ConnectRequestError =
  | OAuthForeignFailure
  | OAuthInvalid
  | OAuthTimedOut;

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_TOKEN_LIFETIME_SECONDS = 365 * 24 * 3600;
const REQUEST_TIMEOUT_MS = 10_000;

// RFC 7636 S256: BASE64URL(SHA256(ASCII(code_verifier))).
export const pkceChallenge = (
  verifier: string
): Effect.Effect<string, OAuthForeignFailure> =>
  foreign(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  ).pipe(Effect.map((digest) => base64Url(new Uint8Array(digest))));

interface Answer {
  ok: boolean;
  payload: Record<string, unknown> | null;
  status: number;
}

const readAnswer = readObject(MAX_RESPONSE_BYTES);

/** Sends one request to an approved OAuth or Teak URL and reads its answer. */
const send = (
  url: string,
  init: {
    body?: URLSearchParams;
    headers?: Record<string, string>;
    method?: "GET" | "POST";
  },
  local: boolean
): Effect.Effect<Answer, ConnectRequestError> =>
  Effect.try({
    try: () => validateOAuthUrl(url, local).href,
    catch: (error) =>
      new OAuthInvalid({
        message: error instanceof Error ? error.message : String(error),
      }),
  }).pipe(
    Effect.flatMap((href) =>
      oauthFetch(
        { ...init, url: href },
        (response) =>
          Effect.map(readAnswer(response), (payload) => ({
            ok: response.ok,
            payload,
            status: response.status,
          })),
        { timeoutMs: REQUEST_TIMEOUT_MS, what: "Teak sign-in request" }
      )
    )
  );

export const connectTokens = Effect.fn("teak.oauth.tokens")(function* (
  auth: AuthDiscovery,
  options: {
    clientId: string;
    grant: Record<string, string>;
    local?: boolean;
  }
) {
  const { ok, payload, status } = yield* send(
    auth.tokenEndpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...options.grant,
        client_id: options.clientId,
        resource: apiResource(auth),
      }),
    },
    options.local ?? false
  );
  return tokenResult(options.grant, { ok, payload, status });
});

const tokenResult = (
  grant: Record<string, string>,
  { ok, payload, status }: Answer
): ConnectTokenResult => {
  if (!ok) {
    if (status !== 400 && status !== 401) {
      return { ok: false, reason: "failed", status };
    }
    const refreshTokenRejected =
      grant.grant_type === "refresh_token" &&
      (payload?.error === "invalid_grant" ||
        payload?.error === "invalid_refresh_token" ||
        payload?.code === "invalid_refresh_token");
    if (refreshTokenRejected) {
      return { ok: false, reason: "refresh_token_rejected", status };
    }
    const clientRejected =
      payload?.error === "invalid_client" ||
      payload?.error === "unauthorized_client";
    return {
      ok: false,
      reason: clientRejected ? "client_rejected" : "rejected",
      status,
    };
  }
  const expiresIn = payload?.expires_in;
  // RFC 6749 section 6: a refresh response may omit refresh_token, and the
  // client keeps the one it sent.
  const keepsRefreshToken =
    grant.grant_type === "refresh_token" &&
    payload !== null &&
    !("refresh_token" in payload);
  const refreshToken = keepsRefreshToken
    ? grant.refresh_token
    : payload?.refresh_token;
  if (
    typeof payload?.access_token !== "string" ||
    !payload.access_token ||
    typeof refreshToken !== "string" ||
    !refreshToken ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > MAX_TOKEN_LIFETIME_SECONDS
  ) {
    return { ok: false, reason: "invalid_response", status };
  }
  return {
    ok: true,
    tokens: {
      accessToken: payload.access_token,
      refreshToken,
      expiresAt: Date.now() + expiresIn * 1000,
      expiresIn,
    },
  };
};

const apiEndpoint = (apiUrl: string, path: string, local: boolean) => {
  let base = validateOAuthUrl(apiUrl, local).href;
  while (base.endsWith("/")) {
    base = base.slice(0, -1);
  }
  return `${base.replace(/\/v1$/, "")}${path}`;
};

// Revokes this app's grant for the signed-in user. Teak confirms only with 204.
// On one 401, refreshAccessToken may return a renewed access token to retry once
// (persist any rotated refresh token before returning) or null to stop.
export const disconnectGrant = Effect.fn("teak.oauth.disconnect")(function* <
  E = never,
>(
  apiUrl: string,
  accessToken: string,
  options: {
    local?: boolean;
    refreshAccessToken?: Effect.Effect<string | null, E>;
  } = {}
) {
  const local = options.local ?? false;
  const endpoint = yield* Effect.try({
    try: () => apiEndpoint(apiUrl, "/v1/oauth/disconnect", local),
    catch: (error) =>
      new OAuthInvalid({
        message: error instanceof Error ? error.message : String(error),
      }),
  });
  const disconnect = (token: string) =>
    send(
      endpoint,
      { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      local
    );
  let answer = yield* disconnect(accessToken);
  if (answer.status === 401 && options.refreshAccessToken) {
    const renewed = yield* options.refreshAccessToken;
    if (renewed === null) {
      return "refresh_rejected" as const;
    }
    answer = yield* disconnect(renewed);
  }
  return answer.status === 204
    ? ("disconnected" as const)
    : ("unconfirmed" as const);
});

// The Teak account ID that owns accessToken, or null when Teak does not
// confirm one. Clients bind saved credentials to this owner.
export const connectOwnerId = Effect.fn("teak.oauth.owner")(function* (
  apiUrl: string,
  accessToken: string,
  options: { local?: boolean } = {}
) {
  const local = options.local ?? false;
  const endpoint = yield* Effect.try({
    try: () => apiEndpoint(apiUrl, "/v1/me", local),
    catch: (error) =>
      new OAuthInvalid({
        message: error instanceof Error ? error.message : String(error),
      }),
  });
  const { ok, payload } = yield* send(
    endpoint,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    local
  );
  if (!ok) {
    return null;
  }
  const data = payload?.data;
  const id =
    data && typeof data === "object" && "id" in data ? data.id : undefined;
  return typeof id === "string" && id ? id : null;
});
