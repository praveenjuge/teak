import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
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
import { internalRoutes, type RunCopy } from "./internal";
import { discoveryRoutes } from "./mcp/discovery";
import { mcpRoutes } from "./mcp/server";
import { readRoutes } from "./reads/routes";
import { vaultFor } from "./vault/userVault";
import { servesAnyWrites, servesWritesFor } from "./writeAccess";

interface AppEnv {
  Bindings: Env;
  Variables: { claims: JWTPayload; session: WorkosSession };
}

/** Every error answers `{ code, error }`, as Convex's API does. */
const ErrorBody = z
  .object({ code: z.string(), error: z.string() })
  .openapi("Error");

const errorBody = (code: string, error: string) => ({ code, error });

const Check = z
  .union([
    z.object({ ok: z.literal(true), migrations: z.number().optional() }),
    z.object({ ok: z.literal(false), error: z.string() }),
    z.object({ ok: z.null(), reason: z.literal("not bound") }),
  ])
  .openapi("HealthCheck");

const Health = z
  .object({
    service: z.literal("teak-api"),
    ok: z.boolean(),
    checks: z.object({ global: Check, vault: Check, core: Check }),
  })
  .openapi("Health");

const healthzRoute = createRoute({
  method: "get",
  path: "/v1/healthz",
  summary: "Whether teak-api and what it depends on answer",
  description:
    "D1 `teak-global` with its migrations applied, a UserVault that wakes with every migration applied, and the Core Worker over its service binding (`ok: null` where none is bound).",
  responses: {
    200: {
      description: "Healthy",
      content: { "application/json": { schema: Health } },
    },
    503: {
      description: "A check failed",
      content: { "application/json": { schema: Health } },
    },
  },
});

const Session = z
  .object({
    workosUserId: z.string(),
    sessionId: z.string(),
    emailVerified: z.boolean(),
  })
  .openapi("Session");

const sessionRoute = createRoute({
  method: "get",
  path: "/app/session",
  summary: "The caller's AuthKit session",
  description:
    "Who the bearer AuthKit session token belongs to, after the checks every `/app` route makes.",
  security: [{ session: [] }],
  responses: {
    200: {
      description: "The verified session",
      content: { "application/json": { schema: Session } },
    },
    401: {
      description: "No valid AuthKit session token",
      content: { "application/json": { schema: ErrorBody } },
    },
    503: {
      description: "WorkOS's signing keys couldn't be read",
      content: { "application/json": { schema: ErrorBody } },
    },
  },
});

export interface AppOptions {
  /** The AuthKit signing keys; tests pass their own. */
  keySet?: (env: Env) => JWTVerifyGetKey;
  /** The account copy behind `/internal`; tests pass their own. */
  runCopy?: RunCopy;
}

/**
 * Checks the request's AuthKit session. `required`, a request without a
 * valid one is refused; otherwise it goes on signed out, as Convex runs an
 * app function for a caller it can't verify.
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
  runCopy,
}: AppOptions = {}) => {
  const app = new OpenAPIHono<AppEnv>();

  // Every answer is about one caller or one moment; no cache keeps any,
  // but OAuth discovery's documents, which say how long caches may.
  app.use("*", async (c, next) => {
    await next();
    if (!c.req.path.startsWith("/.well-known/")) {
      c.header("Cache-Control", "private, no-store");
    }
  });

  app.openapi(healthzRoute, async (c) => {
    const health = await checkHealth(c.env);
    return c.json(
      { service: "teak-api" as const, ...health },
      health.ok ? 200 : 503
    );
  });

  app.use("/app/session", checkSession(keySet, { required: true }));
  app.use("/app/*", checkSession(keySet, { required: false }));
  app.openapi(sessionRoute, (c) => c.json(c.get("session"), 200));

  // Polar's webhooks, verified here (src/billing/polar.ts). The edge sends an
  // account's events to the backend that serves it and the rest (products)
  // to both, so teak-api keeps D1's billing rows where any writes are on and
  // records an account's event only once the account is on teak-api.
  app.post("/polar/events", async (c) => {
    if (!(await servesAnyWrites(c.env))) {
      return c.json(
        errorBody("NOT_SERVED", "teak-api doesn't take writes here yet"),
        501
      );
    }
    return await handlePolarWebhook(c.req.raw, c.env, async (event) => {
      if (await servesWritesFor(c.env, event.teakUserId)) {
        await vaultFor(c.env, event.teakUserId).recordAccountEvent(event);
      }
    });
  });

  app.route(
    "/internal",
    internalRoutes(
      runCopy,
      async (request, env) => await app.fetch(request, env)
    )
  );

  app.openAPIRegistry.registerComponent("securitySchemes", "session", {
    type: "http",
    scheme: "bearer",
    description: "An AuthKit session access token",
  });
  app.doc31("/v1/openapi.json", {
    openapi: "3.1.0",
    info: { title: "teak-api", version: "0" },
  });

  // OAuth discovery, `GET /v1` and the MCP server (src/mcp), before
  // `/v1/*`, which would otherwise take `GET /v1`.
  app.route("/", discoveryRoutes());
  app.route("/", mcpRoutes());

  // Registered last: `/v1/*` would otherwise catch the routes above.
  app.route("/", readRoutes());

  app.notFound((c) => c.json(errorBody("NOT_FOUND", "No such route"), 404));
  app.onError((error, c) => {
    console.error("[teak-api] unhandled", error);
    return c.json(errorBody("INTERNAL", "Something went wrong"), 500);
  });
  return app;
};
