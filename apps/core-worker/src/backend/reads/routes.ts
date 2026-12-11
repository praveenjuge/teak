import { buildPublicApiOpenApi } from "@teak/api/openapi/document";
import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/shared/appApiContract";
import { matchPublicApiOperation } from "@teak/shared/publicApiContract";
import { Effect } from "effect";
import { Hono } from "hono";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { fromPromise } from "../../boundary/entry";
import { handle } from "../../boundary/route";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { GlobalDatabase, Vaults } from "../../services";
import { bootstrapAnswer, isBootstrapFunction } from "../auth/bootstrap";
import type { WorkosSession } from "../auth/workosSession";
import type { Env } from "../env";
import {
  forwardTraces,
  OTLP_TRACES_PATH,
  otlpCorsHeaders,
} from "../tracing/otlpProxy";
import { servesAppWrite } from "../writes/app";
import { appAnswer, appApiHeaders } from "./appApi";
import type { SessionCaller } from "./context";
import { notServedBody } from "./serve";
import { resolveSessionOwner, sessionTeakUserId } from "./session";
import { gatewayHeaders } from "./v1/envelope";
import { serveV1 } from "./v1/http";
import { fromReadResponse, v1Answer } from "./v1/operation";

// The app API (`POST /app/<module>/<name>`) and `/v1` routes: every query
// and GET, and the card writes (src/backend/writes), each answered by its port
// inside the caller's vault. A function the backend doesn't serve answers 501.
//
// `/v1` takes API keys, checked against D1, WorkOS Connect tokens and the
// Teak apps' AuthKit session tokens (src/auth/v1Caller.ts). The MCP server
// (src/mcp) runs its tool calls through `serveV1Operation`, as its caller.

interface ReadEnv {
  Bindings: Env;
  Variables: { claims: JWTPayload; session: WorkosSession };
}

/** A vault no user owns, for a session with no Teak user: every read is empty. */
const NO_USER_VAULT = "__no_user__";

/** A JSON answer with the app API's headers. */
const appJson = (status: number, body: unknown) =>
  fromReadResponse(appAnswer(status, body));

/** The verified session and the Teak owner it resolves to, if any. */
const sessionCaller = (
  verified: WorkosSession | undefined,
  claims: JWTPayload
) =>
  verified
    ? GlobalDatabase.use(({ db }) =>
        resolveSessionOwner(db, verified.workosUserId, verified.emailVerified)
      ).pipe(
        Effect.map((owner): SessionCaller => ({ ...verified, claims, owner }))
      )
    : Effect.succeed(null);

export const readRoutes = (keySet: (env: Env) => JWTVerifyGetKey) => {
  const routes = new Hono<ReadEnv>();

  // CORS preflights, answered as `appApi/http.ts` and `v1CorsPreflight` do.
  routes.options(
    "/app/*",
    () => new Response(null, { status: 204, headers: appApiHeaders() })
  );
  routes.options(
    "/v1/*",
    () => new Response(null, { status: 204, headers: gatewayHeaders() })
  );

  // The apps' trace spans, passed on to PostHog (`tracing/otlpProxy.ts`).
  routes.options(
    OTLP_TRACES_PATH,
    () => new Response(null, { status: 204, headers: otlpCorsHeaders() })
  );
  routes.post(
    OTLP_TRACES_PATH,
    handle<ReadEnv>((c) => forwardTraces(c.req.raw))
  );

  // The public API's OpenAPI document, listing this origin as its
  // development server. Through the edge (Teak's own API) it
  // lists the public servers alone.
  routes.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    const spec = buildPublicApiOpenApi(origin);
    return v1Answer(
      200,
      origin === IN_WORKER_BACKEND_ORIGIN
        ? { ...spec, servers: spec.servers.slice(0, 2) }
        : spec
    );
  });

  routes.post(
    "/app/*",
    handle<ReadEnv>((c) =>
      Effect.gen(function* () {
        const fn = appApiFunctionFor(new URL(c.req.url).pathname);
        if (!fn) {
          return appJson(404, { code: "NOT_FOUND", error: "Not found" });
        }
        const kind = APP_API_FUNCTIONS[fn.name];
        // Sign-in's bootstrap may run for a WorkOS user with no Teak owner
        // yet, so it runs here, not in a vault.
        const { name } = fn;
        if (isBootstrapFunction(name)) {
          const verified = c.get("session") as WorkosSession | undefined;
          const body = yield* fromPromise(() => c.req.text());
          return fromReadResponse(
            yield* bootstrapAnswer(
              c.env,
              name,
              verified ? c.get("claims") : null,
              body
            )
          );
        }
        if (kind !== "query" && !servesAppWrite(fn.name)) {
          return appJson(501, notServedBody(fn.name));
        }
        // Signed out (no token, or one that doesn't verify), a function
        // runs as no one.
        const session = yield* sessionCaller(
          c.get("session") as WorkosSession | undefined,
          c.get("claims")
        );
        const teakUserId = sessionTeakUserId(session);
        const body = yield* fromPromise(() => c.req.text());
        const answer = yield* Vaults.use((vaults) =>
          vaults.call(teakUserId ?? NO_USER_VAULT, (vault, trace) =>
            kind === "query"
              ? vault.serveRead(
                  {
                    kind: "app",
                    name: fn.name,
                    body,
                    requestUrl: c.req.url,
                    session,
                  },
                  trace
                )
              : vault.serveWrite(
                  {
                    kind: "app",
                    name: fn.name,
                    body,
                    requestUrl: c.req.url,
                    session,
                    teakUserId,
                  },
                  trace
                )
          )
        );
        return fromReadResponse(answer);
      })
    )
  );

  routes.on(
    ["GET", "POST", "PUT", "PATCH", "DELETE"],
    "/v1/*",
    handle<ReadEnv>((c) =>
      Effect.gen(function* () {
        const match = matchPublicApiOperation(
          c.req.method,
          new URL(c.req.url).pathname
        );
        if (!match) {
          return v1Answer(404, { code: "NOT_FOUND", error: "No such route" });
        }
        return yield* serveV1({
          env: c.env,
          keySet: keySet(c.env),
          operationId: match.operationId,
          params: match.params,
          request: c.req.raw,
        });
      })
    )
  );

  return routes;
};
