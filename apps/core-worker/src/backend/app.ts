import { Effect } from "effect";
import { Hono } from "hono";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { fromPromise } from "../boundary/entry";
import { answerJson, handle, handleMiddleware } from "../boundary/route";
import { Vaults } from "../services";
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
  Variables: { claims: JWTPayload; session: WorkosSession };
}

/** Every error answers `{ code, error }`. */
const errorBody = (code: string, error: string) => ({ code, error });

export interface AppOptions {
  /** The AuthKit signing keys; tests pass their own. */
  keySet?: (env: Env) => JWTVerifyGetKey;
}

/**
 * Checks the request's AuthKit session. `required`, a request without a
 * valid one is refused; otherwise it goes on signed out.
 */
const checkSession = (
  keySet: NonNullable<AppOptions["keySet"]>,
  { required }: { required: boolean }
) =>
  handleMiddleware<AppEnv>((c, next) =>
    Effect.gen(function* () {
      const token = bearerToken(c.req.header("Authorization"));
      const verified = token
        ? yield* checkSessionToken(token, {
            clientId: c.env.WORKOS_CLIENT_ID,
            keySet: keySet(c.env),
          }).pipe(
            Effect.catchTag("SessionCheckUnavailable", ({ cause }) =>
              Effect.logError("[auth] AuthKit keys unavailable", cause).pipe(
                Effect.andThen(
                  answerJson(
                    errorBody(
                      "UNAVAILABLE",
                      "Sign-in can't be checked right now"
                    ),
                    503
                  )
                )
              )
            )
          )
        : null;
      if (verified) {
        c.set("session", verified.session);
        c.set("claims", verified.claims);
      } else if (required) {
        return yield* answerJson(
          errorBody("UNAUTHENTICATED", "Sign in to use this route"),
          401
        );
      }
      yield* next;
    })
  );

export const createApp = ({
  keySet = (env) => workosKeySet(env.WORKOS_CLIENT_ID, env.WORKOS_API_BASE_URL),
}: AppOptions = {}) => {
  const app = new Hono<AppEnv>();

  // Every answer is about one caller or one moment; no cache keeps any,
  // but OAuth discovery's documents, which say how long caches may.
  app.use("*", async (c, next) => {
    await next();
    // A WebSocket's 101 answer carries the socket; its headers are fixed.
    if (c.res.status === 101) {
      return;
    }
    if (!c.req.path.startsWith("/.well-known/")) {
      c.header("Cache-Control", "private, no-store");
    }
  });

  app.get(
    "/v1/healthz",
    handle<AppEnv>((c) =>
      health(c.env.CORE).pipe(
        Effect.map((checked) =>
          c.json({ service: "teak-api", ...checked }, checked.ok ? 200 : 503)
        )
      )
    )
  );

  // The live library socket (src/backend/live.ts) checks its own credential,
  // which comes as a subprotocol, so before the session middleware.
  app.get(
    "/app/live",
    handle<AppEnv>((c) => liveSocket(c.req.raw, c.env, keySet(c.env)))
  );

  app.use("/app/session", checkSession(keySet, { required: true }));
  app.use("/app/*", checkSession(keySet, { required: false }));
  app.get("/app/session", (c) => c.json(c.get("session")));

  // Polar's webhooks, verified here (src/billing/polar.ts). An event about
  // an account is also kept in that account's vault.
  app.post(
    "/polar/events",
    handle<AppEnv>((c) =>
      Effect.gen(function* () {
        const vaults = yield* Vaults;
        return yield* polarWebhook(c.req.raw, c.env, (event) =>
          vaults.call(event.teakUserId, (vault) =>
            vault.recordAccountEvent(event)
          )
        ).pipe(Effect.orDie);
      })
    )
  );

  // App Store Connect's webhook starts the Apple release status check
  // (src/backend/releases/appStoreConnect.ts).
  app.post(
    "/app-store-connect/events",
    handle<AppEnv>((c) =>
      fromPromise(() => handleAppStoreConnectWebhook(c.req.raw, c.env))
    )
  );

  app.route("/internal", internalRoutes());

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
  return app;
};
