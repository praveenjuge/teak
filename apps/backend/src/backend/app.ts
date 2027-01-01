import { CLIENT_LISTS_PATH } from "@teak/shared/service/clientListsPath";
import { Effect } from "effect";
import { fromPromise, runEntryPoint } from "../boundary/entry";
import { makeRouter, route } from "../boundary/router";
import { Vaults } from "../services";
import { log } from "../services/logging";
import { syncSocket } from "../sync/route";
import type { KeySet } from "./auth/jwksCache";
import { workosKeySet } from "./auth/workosSession";
import { polarWebhook } from "./billing/polar";
import type { Env } from "./env";
import { health } from "./health";
import { internalRoutes } from "./internal";
import { liveSocket } from "./live";
import { discoveryRoutes } from "./mcp/discovery";
import { mcpRoutes } from "./mcp/server";
import { readRoutes } from "./reads/routes";
import { handleAppStoreConnectWebhook } from "./releases/appStoreConnect";

const errorBody = (code: string, error: string) => ({ code, error });

export interface AppOptions {
  /** The AuthKit signing keys; tests pass their own. */
  keySet?: (env: Env) => KeySet;
}

const jsonError = (code: string, error: string, status: number) =>
  Response.json(errorBody(code, error), { status });

const withNoStore = (request: Request, response: Response): Response => {
  // A WebSocket's 101 answer carries the socket; its headers are fixed. OAuth
  // discovery's documents and the client lists say themselves how long caches
  // may keep them.
  const { pathname } = new URL(request.url);
  if (
    response.status === 101 ||
    pathname.startsWith("/.well-known/") ||
    pathname === CLIENT_LISTS_PATH
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

export const createApp = ({
  keySet = (env) => workosKeySet(env.WORKOS_CLIENT_ID, env.WORKOS_API_BASE_URL),
}: AppOptions = {}) => {
  const router = makeRouter([
    route("GET", "/v1/healthz", ({ env }) =>
      health(env.CORE).pipe(
        Effect.map((checked) =>
          Response.json(
            { service: "teak-backend", ...checked },
            { status: checked.ok ? 200 : 503 }
          )
        )
      )
    ),

    // The live library socket (src/backend/live.ts) checks its own
    // credential, which comes as a subprotocol, not a session.
    route("GET", "/app/live", ({ ctx, env, request }) =>
      liveSocket(request, env, keySet(env), ctx)
    ),

    route("GET", "/app/sync", ({ env, request }) =>
      syncSocket(request, env, keySet(env))
    ),

    // Polar's webhooks, verified here (src/billing/polar.ts). That
    // account's vault is told of its new plan, and keeps the event.
    route("POST", "/polar/events", ({ env, request }) =>
      Effect.gen(function* () {
        const vaults = yield* Vaults;
        return yield* polarWebhook(request, env, {
          onAccountEvent: (event) =>
            vaults.call(event.teakUserId, (vault) =>
              vault.recordAccountEvent(event)
            ),
          onPlanChanged: (teakUserId) =>
            vaults.call(teakUserId, (vault) =>
              vault.accountPlanChanged(teakUserId)
            ),
        }).pipe(Effect.orDie);
      })
    ),

    // App Store Connect's webhook starts the Apple release status check
    // (src/backend/releases/appStoreConnect.ts).
    // OAuth discovery, `GET /v1` and the public `GET /healthz`.
    ...discoveryRoutes(),

    // The MCP server (src/mcp).
    ...mcpRoutes(),

    ...internalRoutes(),

    route("POST", "/app-store-connect/events", ({ env, request }) =>
      fromPromise(() => handleAppStoreConnectWebhook(request, env))
    ),

    ...readRoutes(keySet),
  ]);

  /** `request`'s answer, from its route: 404 when none takes it. */
  const serve = (
    request: Request,
    env: Env,
    ctx: ExecutionContext = NO_CTX
  ): Promise<Response> =>
    runEntryPoint(
      { ctx, env },
      Effect.map(router({ ctx, env, request }), (routed) =>
        withNoStore(
          request,
          routed ?? jsonError("NOT_FOUND", "No such route", 404)
        )
      )
    ).catch((error: unknown) => {
      // The router reported it (`runEntryPoint`); the caller gets a 500.
      log.error("[backend] unhandled", {
        error: error instanceof Error ? error : String(error),
      });
      return withNoStore(
        request,
        jsonError("INTERNAL", "Something went wrong", 500)
      );
    });

  return {
    fetch: serve,
    request: (input: string | Request, init?: RequestInit, env?: Env) =>
      serve(
        input instanceof Request
          ? input
          : new Request(new URL(input, "http://localhost"), init),
        env as Env
      ),
  };
};

const NO_CTX = {
  passThroughOnException: () => undefined,
  props: {},
  waitUntil: (promise: Promise<unknown>) => {
    promise.catch(() => undefined);
  },
} as unknown as ExecutionContext;
