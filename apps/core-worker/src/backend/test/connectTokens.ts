import { Effect } from "effect";
import { USER_ID } from "./authKit";
import { rsaKeyPair, signJwt, type TestClaims } from "./jwtKit";

// A WorkOS Connect issuer stand-in: its JWKS, served where
// `auth/workosConnectTokens.ts` looks for it (`<issuer>/oauth2/jwks`)
// through a stubbed `fetch`, and access tokens signed with its key.

export const CONNECT_ISSUER = "https://teak-api-connect.authkit.app";
export const CONNECT_CLIENT = "client_01TEAKAPICONNECTAPP";
export const CONSENT_ID = "app_consent_01TEAKAPITEST";
export const API_RESOURCE = "https://teakvault.com/api";
export const MCP_RESOURCE = "https://teakvault.com/mcp";

// One key pair for every test file: the token check keeps the issuer's
// keys for the isolate's life, as a Worker does.
const keys = await rsaKeyPair("connect");
const { jwk } = keys;

export const fakeConnectIssuer = () => {
  const { privateKey } = keys;
  const realFetch = globalThis.fetch;
  /** Serves the issuer's keys; anything else goes to `fallback`. */
  const install = (
    fallback: typeof fetch = () =>
      Effect.runPromise(
        Effect.succeed(new Response("not found", { status: 404 }))
      )
  ) => {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === `${CONNECT_ISSUER}/oauth2/jwks`
        ? Effect.runPromise(Effect.succeed(Response.json({ keys: [jwk] })))
        : fallback(input, init);
    }) as typeof fetch;
  };
  const restore = () => {
    globalThis.fetch = realFetch;
  };
  const sign = (claims: TestClaims = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(privateKey, {
      iss: CONNECT_ISSUER,
      aud: API_RESOURCE,
      sub: USER_ID,
      sid: CONSENT_ID,
      client_id: CONNECT_CLIENT,
      scope: "openid profile email offline_access",
      iat: now,
      exp: now + 300,
      ...claims,
    });
  };
  return { install, restore, sign };
};
