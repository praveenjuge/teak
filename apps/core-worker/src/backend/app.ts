import { Effect } from "effect";
import { Hono } from "hono";
import { fromPromise, runEntryPoint } from "../boundary/entry";
import { answerJson, handleMiddleware } from "../boundary/route";
import { makeRouter, route } from "../boundary/router";
import { Vaults } from "../services";
import type { JwtClaims, KeySet } from "./auth/jwksCache";
import {
  bearerToken,
  checkSessionToken,
  type WorkosSession,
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

interface AppEnv {
  Bindings: Env;
  Variables: { claims: JwtClaims; session: WorkosSession };
}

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

/**
 * Checks the request's AuthKit session for the app API routes still on
 * Hono: a valid one is kept on the context; without one the request goes
 * on signed out.
 */
const checkSession = (keySet: NonNullable<AppOptions["keySet"]>) =>
  handleMiddleware<AppEnv>((c, next) =>
    Effect.gen(function* () {
      const verified = yield* sessionOf(
        c.req.header("Authorization"),
        c.env,
        keySet
      );
      if (verified) {
        c.set("session", verified.session);
        c.set("claims", verified.claims);
      }
      yield* next;
    })
  );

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
    // Operator routes (src/backend/internal.ts), behind the admin token.
    ...internalRoutes(),

    route("POST", "/app-store-connect/events", ({ env, request }) =>
      fromPromise(() => handleAppStoreConnectWebhook(request, env))
    ),
  ]);

  // The routes not moved to the router yet.
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    await next();
    if (c.res.status !== 101 && !c.req.path.startsWith("/.well-known/")) {
      c.header("Cache-Control", "private, no-store");
    }
  });
  app.use("/app/*", checkSession(keySet));

  // OAuth discovery, `GET /v1` and the MCP server (src/mcp), before
  // `/v1/*`, which would otherwise take `GET /v1`.
  app.route("/", discoveryRoutes());
  app.route("/", mcpRoutes());

  // Registered last: `/v1/*` would otherwise catch the routes above.
  app.route("/", readRoutes(keySet));

  app.notFound((c) => c.json(errorBody("NOT_FOUND", "No such route"), 404));
  // What a route's boundary (`handle`) rejects with: a failure no route
  // answered, or a defect. The Worker's fetch boundary reports the 500.
  app.onError((error, c) => {
    console.error("[backend] unhandled", error);
    return c.json(errorBody("INTERNAL", "Something went wrong"), 500);
  });

  /** `request`'s answer: the router's, else the Hono app's. */
  const serve = (
    request: Request,
    env: Env,
    ctx: ExecutionContext = NO_CTX
  ): Promise<Response> =>
    runEntryPoint(
      { ctx, env },
      Effect.flatMap(router({ ctx, env, request }), (routed) =>
        routed
          ? Effect.succeed(withNoStore(request, routed))
          : // Hono answers its own failures (`onError`): never rejects.
            fromPromise(() => app.fetch(request, env, ctx))
      )
    ).catch((error: unknown) => {
      // The router reported it (`runEntryPoint`); the caller gets a 500.
      console.error("[backend] unhandled", error);
      return jsonError("INTERNAL", "Something went wrong", 500);
    });

  return {
    fetch: serve,
    /** As Hono's `app.request`: a path or URL, for tests. */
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
