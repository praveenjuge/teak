import { Effect } from "effect";
import { fromPromise, runEntryPoint } from "../boundary/entry";
import { answerJson } from "../boundary/route";
import { makeRouter, route } from "../boundary/router";
import { Vaults } from "../services";
import { syncSocket } from "../sync/route";
import type { KeySet } from "./auth/jwksCache";
import {
  bearerToken,
  checkSessionToken,
  workosKeySet,
} from "./auth/workosSession";
import { polarWebhook } from "./billing/polar";
import type { Env } from "./env";
import { health } from "./health";
import { internalRoutes } from "./internal";
import { liveSocket } from "./live";
import { discoveryRoutes } from "./mcp/discovery";
import { mcpRoutes } from "./mcp/server";
import { readRoutes } from "./reads/routes";
import { handleAppStoreConnectWebhook } from "./releases/appStoreConnect";

/** Every error answers `{ code, error }`. */
const errorBody = (code: string, error: string) => ({ code, error });

export interface AppOptions {
  /** The AuthKit signing keys; tests pass their own. */
  keySet?: (env: Env) => KeySet;
}

/**
 * The request's AuthKit session, or null when it has none or it doesn't
 * verify. Answers 503 when the keys can't be read.
 */
const sessionOf = (
  authorization: string | undefined,
  env: Env,
  keySet: NonNullable<AppOptions["keySet"]>
) => {
  const token = bearerToken(authorization);
  return token
    ? checkSessionToken(token, {
        clientId: env.WORKOS_CLIENT_ID,
        keySet: keySet(env),
      }).pipe(
        Effect.catchTag("SessionCheckUnavailable", ({ cause }) =>
          Effect.logError("[auth] AuthKit keys unavailable", cause).pipe(
            Effect.andThen(
              answerJson(
                errorBody("UNAVAILABLE", "Sign-in can't be checked right now"),
                503
              )
            )
          )
        )
      )
    : Effect.succeed(null);
};

/** `{ code, error }` as a JSON Response. */
const jsonError = (code: string, error: string, status: number) =>
  Response.json(errorBody(code, error), { status });

/** Every answer is about one caller or one moment: no cache keeps any. */
const withNoStore = (request: Request, response: Response): Response => {
  // A WebSocket's 101 answer carries the socket; its headers are fixed. OAuth
  // discovery's documents say themselves how long caches may keep them.
  if (
    response.status === 101 ||
    new URL(request.url).pathname.startsWith("/.well-known/")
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
            { service: "teak-api", ...checked },
            { status: checked.ok ? 200 : 503 }
          )
        )
      )
    ),

    // The live library socket (src/backend/live.ts) checks its own
    // credential, which comes as a subprotocol, not a session.
    route("GET", "/app/live", ({ env, request }) =>
      liveSocket(request, env, keySet(env))
    ),

    // The offline sync socket (src/sync/route.ts), checked the same way.
    route("GET", "/app/sync", ({ env, request }) =>
      syncSocket(request, env, keySet(env))
    ),

    route("GET", "/app/session", ({ env, request }) =>
      Effect.map(
        sessionOf(
          request.headers.get("Authorization") ?? undefined,
          env,
          keySet
        ),
        (verified) =>
          verified
            ? Response.json(verified.session)
            : jsonError("UNAUTHENTICATED", "Sign in to use this route", 401)
      )
    ),

    // Polar's webhooks, verified here (src/billing/polar.ts). An event about
    // an account is also kept in that account's vault.
    route("POST", "/polar/events", ({ env, request }) =>
      Effect.gen(function* () {
        const vaults = yield* Vaults;
        return yield* polarWebhook(request, env, (event) =>
          vaults.call(event.teakUserId, (vault) =>
            vault.recordAccountEvent(event)
          )
        ).pipe(Effect.orDie);
      })
    ),

    // App Store Connect's webhook starts the Apple release status check
    // (src/backend/releases/appStoreConnect.ts).
    // OAuth discovery, `GET /v1` and the public `GET /healthz`.
    ...discoveryRoutes(),

    // The MCP server (src/mcp).
    ...mcpRoutes(),

    // Operator routes (src/backend/internal.ts), behind the admin token.
    ...internalRoutes(),

    route("POST", "/app-store-connect/events", ({ env, request }) =>
      fromPromise(() => handleAppStoreConnectWebhook(request, env))
    ),

    // The app API and `/v1` (src/backend/reads), checking the session
    // themselves.
    ...readRoutes(keySet, (request, env) =>
      sessionOf(request.headers.get("Authorization") ?? undefined, env, keySet)
    ),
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
      console.error("[backend] unhandled", error);
      return withNoStore(
        request,
        jsonError("INTERNAL", "Something went wrong", 500)
      );
    });

  return {
    fetch: serve,
    /** A path or URL, as Hono's `app.request` took it: for tests. */
    request: (input: string | Request, init?: RequestInit, env?: Env) =>
      serve(
        input instanceof Request
          ? input
          : new Request(new URL(input, "http://localhost"), init),
        env as Env
      ),
  };
};

/** Tests' requests have no `ctx`: background work just runs. */
const NO_CTX = {
  passThroughOnException: () => undefined,
  props: {},
  waitUntil: (promise: Promise<unknown>) => {
    promise.catch(() => undefined);
  },
} as unknown as ExecutionContext;
