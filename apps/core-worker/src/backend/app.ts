import { Hono, type MiddlewareHandler } from "hono";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { runThrowingCause, Vaults } from "../services";
import {
  bearerToken,
  type VerifiedSession,
  verifyWorkosSessionClaims,
  type WorkosSession,
  workosKeySet,
} from "./auth/workosSession";
import { handlePolarWebhook } from "./billing/polar";
import type { Env } from "./env";
import { checkHealth } from "./health";
import { internalRoutes } from "./internal";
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
const checkSession =
  (
    keySet: NonNullable<AppOptions["keySet"]>,
    { required }: { required: boolean }
  ): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const token = bearerToken(c.req.header("Authorization"));
    let verified: VerifiedSession | null = null;
    if (token) {
      try {
        verified = await verifyWorkosSessionClaims(token, {
          clientId: c.env.WORKOS_CLIENT_ID,
          keySet: keySet(c.env),
        });
      } catch (error) {
        console.error("[auth] AuthKit keys unavailable", error);
        return c.json(
          errorBody("UNAVAILABLE", "Sign-in can't be checked right now"),
          503
        );
      }
    }
    if (!verified) {
      if (!required) {
        await next();
        return;
      }
      return c.json(
        errorBody("UNAUTHENTICATED", "Sign in to use this route"),
        401
      );
    }
    c.set("session", verified.session);
    c.set("claims", verified.claims);
    await next();
  };

export const createApp = ({
  keySet = (env) => workosKeySet(env.WORKOS_CLIENT_ID, env.WORKOS_API_BASE_URL),
}: AppOptions = {}) => {
  const app = new Hono<AppEnv>();

  // Every answer is about one caller or one moment; no cache keeps any,
  // but OAuth discovery's documents, which say how long caches may.
  app.use("*", async (c, next) => {
    await next();
    if (!c.req.path.startsWith("/.well-known/")) {
      c.header("Cache-Control", "private, no-store");
    }
  });

  app.get("/v1/healthz", async (c) => {
    const health = await checkHealth(c.env);
    return c.json({ service: "teak-api", ...health }, health.ok ? 200 : 503);
  });

  app.use("/app/session", checkSession(keySet, { required: true }));
  app.use("/app/*", checkSession(keySet, { required: false }));
  app.get("/app/session", (c) => c.json(c.get("session")));

  // Polar's webhooks, verified here (src/billing/polar.ts). An event about
  // an account is also kept in that account's vault.
  app.post(
    "/polar/events",
    async (c) =>
      await handlePolarWebhook(c.req.raw, c.env, async (event) => {
        await runThrowingCause(
          Vaults.layer(c.env.USER_VAULT),
          Vaults.use((vaults) =>
            vaults.call(event.teakUserId, (vault) =>
              vault.recordAccountEvent(event)
            )
          )
        );
      })
  );

  // App Store Connect's webhook starts the Apple release status check
  // (src/backend/releases/appStoreConnect.ts).
  app.post(
    "/app-store-connect/events",
    async (c) => await handleAppStoreConnectWebhook(c.req.raw, c.env)
  );

  app.route("/internal", internalRoutes());

  // OAuth discovery, `GET /v1` and the MCP server (src/mcp), before
  // `/v1/*`, which would otherwise take `GET /v1`.
  app.route("/", discoveryRoutes());
  app.route("/", mcpRoutes());

  // Registered last: `/v1/*` would otherwise catch the routes above.
  app.route("/", readRoutes(keySet));

  app.notFound((c) => c.json(errorBody("NOT_FOUND", "No such route"), 404));
  app.onError((error, c) => {
    console.error("[backend] unhandled", error);
    return c.json(errorBody("INTERNAL", "Something went wrong"), 500);
  });
  return app;
};
