import {
  OAUTH_PROTECTED_RESOURCE_PATH,
  OAUTH_PROTECTED_RESOURCE_PATHS,
  PUBLIC_API_OPERATION_IDS,
  publicApiEndpointLabel,
  TEAK_OAUTH_CLIENTS_PATH,
} from "@teak/api/contract";
import { CLIENT_LISTS_PATH } from "@teak/shared/service/clientListsPath";
import { isLocalDevelopmentHostname } from "@teak/shared/web/localHosts";
import { OAUTH_SURFACES } from "@teak/shared/account/oauthSurfaces";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/service/publicApiHeaders";
import { Data, Effect, Result } from "effect";
import { type RouteHandler, route } from "../../boundary/router";
import { uuidUnsafe } from "../../services/crypto";
import { connectIssuer, connectResources } from "../auth/connect";
import { clientListsDocument } from "../documents/clientLists";
import type { Env } from "../env";
import { WORKOS_CLIENT_ID } from "../workos/ids";
import { MCP_CORS_HEADERS } from "./protocol";

// OAuth discovery and the API's index: `/.well-known/oauth-protected-resource` (and `/mcp` under it) for
// MCP clients, `/.well-known/teak-oauth-clients.json` for Teak's own
// clients and the SDK, `GET /v1`, and the public API's `GET /healthz` (a
// liveness answer; `GET /v1/healthz` in app.ts checks what the backend depends
// on). None takes a credential. A deployment
// missing its Connect issuer, resources or clients answers 500.

export const API_VERSION = "v1";

/** What `GET /v1` lists: every operation except the two outside `/v1/`. */
const V1_ENDPOINTS: readonly string[] = PUBLIC_API_OPERATION_IDS.filter(
  (id) => id !== "getHealth" && id !== "getApiDiscovery"
).map(publicApiEndpointLabel);

const API_AUTH_HINT =
  "Authorization: Bearer <token> (OAuth access token or teakapi_ API key)";
const MCP_TRANSPORT = "streamable-http";
const PROD_PUBLIC_MCP_URL = "https://teakvault.com/mcp";
const OAUTH_SCOPES_SUPPORTED = ["profile", "email", "offline_access"];

export const DISCOVERY_CACHE_CONTROL = "public, max-age=300";

/** `json` in `publicApi/http/shared.ts`. */
export const apiJson = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });

/** `withPublicApiGatewayHeaders`: the API's CORS headers and a request ID. */
export const withGatewayHeaders = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(PUBLIC_API_CORS_HEADERS)) {
    headers.set(key, value);
  }
  if (!headers.has("X-Request-Id")) {
    headers.set("X-Request-Id", uuidUnsafe());
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/** `withMcpCors`: the gateway's headers, then the MCP server's CORS. */
export const withMcpCors = (response: Response): Response => {
  const headers = new Headers(withGatewayHeaders(response).headers);
  for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/** This deployment lacks a setting its discovery documents name. */
export class DiscoveryMisconfigured extends Data.TaggedError(
  "DiscoveryMisconfigured"
)<{ readonly message: string }> {}

type Configured<A> = Result.Result<A, DiscoveryMisconfigured>;

const misconfigured = (message: string) =>
  Result.fail(new DiscoveryMisconfigured({ message }));

const publicOrigin = (env: Env): Configured<string | undefined> => {
  const raw = env.PUBLIC_ORIGIN?.trim();
  if (!raw) {
    return Result.succeed(undefined);
  }
  if (!URL.canParse(raw)) {
    return misconfigured(
      `PUBLIC_ORIGIN environment variable is not a valid origin (received: "${raw}"). Example: https://teak.example.com`
    );
  }
  const { origin } = new URL(raw);
  return Result.succeed(origin === "null" ? undefined : origin);
};

const devApiOrigin = (env: Env): string | undefined => {
  const raw = env.TEAK_DEV_API_URL?.trim();
  if (!raw) {
    return;
  }
  const url = new URL(raw);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

/** `getPublicMcpUrl`: where clients reach the MCP server. */
export const publicMcpUrl = (
  env: Env,
  requestUrl: string
): Configured<string> =>
  Result.map(publicOrigin(env), (configured) => {
    if (configured) {
      return `${configured}/mcp`;
    }
    const { hostname, origin } = new URL(requestUrl);
    return isLocalDevelopmentHostname(hostname) || origin === devApiOrigin(env)
      ? `${origin}/mcp`
      : PROD_PUBLIC_MCP_URL;
  });

export const protectedResourceUrl = (
  env: Env,
  requestUrl: string
): Configured<string> =>
  Result.map(publicMcpUrl(env, requestUrl), (url) => {
    const { origin, pathname } = new URL(url);
    return `${origin}${OAUTH_PROTECTED_RESOURCE_PATH}${pathname}`;
  });

const checkIssuer = (env: Env): Configured<string> => {
  const issuer = connectIssuer(env);
  return issuer
    ? Result.succeed(issuer)
    : misconfigured("WORKOS_AUTHKIT_DOMAIN is required.");
};

/** `readWorkosResources`, refusing an origin it can't use. */
export const checkResources = (env: Env) => {
  const resources = connectResources(env);
  return resources
    ? Result.succeed(resources)
    : misconfigured(
        "WORKOS_RESOURCE_ORIGIN must be an HTTPS (or loopback) origin without a path or trailing slash."
      );
};

/** `readWorkosConnectClients`: each OAuth surface's Connect client. */
const connectClients = (env: Env): Configured<Record<string, string>> => {
  const configured: Record<string, string | undefined> = {
    cli: env.WORKOS_CONNECT_CLI_CLIENT_ID,
    raycast: env.WORKOS_CONNECT_RAYCAST_CLIENT_ID,
    chrome: env.WORKOS_CONNECT_CHROME_CLIENT_ID,
    firefox: env.WORKOS_CONNECT_FIREFOX_CLIENT_ID,
  };
  return Result.map(
    Result.all(
      OAUTH_SURFACES.map((surface) => {
        const clientId = configured[surface];
        return clientId && WORKOS_CLIENT_ID.test(clientId)
          ? Result.succeed([surface, clientId] as const)
          : misconfigured(
              `Missing or invalid WorkOS Connect client for ${surface}.`
            );
      })
    ),
    Object.fromEntries
  );
};

/** `buildProtectedResourceMetadata` (RFC 9728). */
export const protectedResourceMetadata = (env: Env) =>
  Result.gen(function* () {
    return {
      resource: (yield* checkResources(env)).mcp,
      authorization_servers: [yield* checkIssuer(env)],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", ...OAUTH_SCOPES_SUPPORTED],
      resource_name: "Teak",
    };
  });

/**
 * `buildTeakOAuthClients`. Published clients still read `primary`, and
 * teak-sdk up to 1.0.86 needs a `safari` client, so it repeats the CLI's.
 */
export const teakOAuthClients = (env: Env) =>
  Result.gen(function* () {
    const clients = yield* connectClients(env);
    const issuer = yield* checkIssuer(env);
    return {
      primary: "workos",
      issuer,
      clients: { ...clients, safari: clients.cli },
      resource: (yield* checkResources(env)).mcp,
      authorization_endpoint: new URL("/oauth2/authorize", issuer).href,
      token_endpoint: new URL("/oauth2/token", issuer).href,
      code_challenge_methods_supported: ["S256"],
    };
  });

const v1Preflight = () =>
  withGatewayHeaders(new Response(null, { status: 204 }));

const discoveryDocument =
  (build: (env: Env) => Configured<Response>): RouteHandler =>
  ({ env }) =>
    Effect.fromResult(build(env)).pipe(
      Effect.catchTag("DiscoveryMisconfigured", (error) =>
        Effect.logError("[discovery] misconfigured", error).pipe(
          Effect.as(
            apiJson(500, {
              code: "INTERNAL_ERROR",
              error: "Something went wrong",
            })
          )
        )
      )
    );

const preflight =
  (response: () => Response): RouteHandler =>
  () =>
    Effect.sync(response);

export const discoveryRoutes = () => [
  ...OAUTH_PROTECTED_RESOURCE_PATHS.flatMap((path) => [
    route(
      "OPTIONS",
      path,
      preflight(() => withMcpCors(new Response(null, { status: 204 })))
    ),
    route(
      "GET",
      path,
      discoveryDocument((env) =>
        Result.map(protectedResourceMetadata(env), (metadata) =>
          withMcpCors(
            apiJson(200, metadata, {
              "Cache-Control": DISCOVERY_CACHE_CONTROL,
            })
          )
        )
      )
    ),
  ]),

  route("OPTIONS", TEAK_OAUTH_CLIENTS_PATH, preflight(v1Preflight)),
  route(
    "GET",
    TEAK_OAUTH_CLIENTS_PATH,
    discoveryDocument((env) =>
      Result.map(teakOAuthClients(env), (clients) =>
        withGatewayHeaders(
          apiJson(200, clients, {
            "Cache-Control": DISCOVERY_CACHE_CONTROL,
          })
        )
      )
    )
  ),

  // `discoveryV1`: the API's index, naming the MCP server.
  route("OPTIONS", "/v1", preflight(v1Preflight)),
  route("GET", "/v1", ({ env, request }) =>
    Effect.fromResult(publicMcpUrl(env, request.url)).pipe(
      Effect.orDie,
      Effect.map((endpoint) =>
        withGatewayHeaders(
          apiJson(200, {
            version: API_VERSION,
            endpoints: V1_ENDPOINTS,
            auth: API_AUTH_HINT,
            mcp: {
              endpoint,
              transport: MCP_TRANSPORT,
              auth: API_AUTH_HINT,
            },
          })
        )
      )
    )
  ),

  // The lists the apps and the extension read instead of waiting for a store
  // release (`@teak/shared/service/clientLists`).
  route("OPTIONS", CLIENT_LISTS_PATH, preflight(v1Preflight)),
  route("GET", CLIENT_LISTS_PATH, () =>
    Effect.map(clientListsDocument, ({ body, etag }) =>
      withGatewayHeaders(
        new Response(body, {
          headers: {
            "Cache-Control": DISCOVERY_CACHE_CONTROL,
            "Content-Type": "application/json; charset=utf-8",
            ETag: etag,
          },
        })
      )
    )
  ),

  route(
    "GET",
    "/healthz",
    preflight(() =>
      withGatewayHeaders(
        apiJson(200, {
          status: "ok",
          service: "teak-backend",
          version: API_VERSION,
        })
      )
    )
  ),
];
