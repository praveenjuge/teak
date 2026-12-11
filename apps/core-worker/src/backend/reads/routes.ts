import {
  APP_API_FUNCTIONS,
  appApiFunctionFor,
} from "@teak/api/appApi/contract";
import { matchPublicApiOperation } from "@teak/api/contract";
import { buildPublicApiOpenApi } from "@teak/api/openapi/document";
import { Effect } from "effect";
import { fromPromise } from "../../boundary/entry";
import { type RouteServices, route } from "../../boundary/router";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { GlobalDatabase, Vaults } from "../../services";
import { bootstrapAnswer, isBootstrapFunction } from "../auth/bootstrap";
import type { JwtClaims, KeySet } from "../auth/jwksCache";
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

/** The request's verified AuthKit session and its claims, if it has one. */
export type SessionCheck = (
  request: Request,
  env: Env
) => Effect.Effect<
  { claims: JwtClaims; session: WorkosSession } | null,
  unknown,
  RouteServices
>;

/** An empty answer to a CORS preflight. */
const preflight = (headers: () => HeadersInit) => () =>
  Effect.sync(() => new Response(null, { status: 204, headers: headers() }));

/** A vault no user owns, for a session with no Teak user: every read is empty. */
const NO_USER_VAULT = "__no_user__";

/** A JSON answer with the app API's headers. */
const appJson = (status: number, body: unknown) =>
  fromReadResponse(appAnswer(status, body));

/** The verified session and the Teak owner it resolves to, if any. */
const sessionCaller = (verified: WorkosSession, claims: JwtClaims) =>
  GlobalDatabase.use(({ db }) =>
    resolveSessionOwner(db, verified.workosUserId, verified.emailVerified)
  ).pipe(
    Effect.map((owner): SessionCaller => ({ ...verified, claims, owner }))
  );

export const readRoutes = (
  keySet: (env: Env) => KeySet,
  checkSession: SessionCheck
) => [
  // CORS preflights, answered as `appApi/http.ts` and `v1CorsPreflight` do.
  route("OPTIONS", "/app/*", preflight(appApiHeaders)),
  route("OPTIONS", "/v1/*", preflight(gatewayHeaders)),

  // The apps' trace spans, passed on to PostHog (`tracing/otlpProxy.ts`).
  route("OPTIONS", OTLP_TRACES_PATH, preflight(otlpCorsHeaders)),
  route("POST", OTLP_TRACES_PATH, ({ request }) => forwardTraces(request)),

  // The public API's OpenAPI document, listing this origin as its
  // development server. Through the edge (Teak's own API) it
  // lists the public servers alone.
  route("GET", "/openapi.json", ({ request }) =>
    Effect.sync(() => {
      const origin = new URL(request.url).origin;
      const spec = buildPublicApiOpenApi(origin);
      return v1Answer(
        200,
        origin === IN_WORKER_BACKEND_ORIGIN
          ? { ...spec, servers: spec.servers.slice(0, 2) }
          : spec
      );
    })
  ),

  route("POST", "/app/*", ({ env, request }) =>
    Effect.gen(function* () {
      const fn = appApiFunctionFor(new URL(request.url).pathname);
      if (!fn) {
        return appJson(404, { code: "NOT_FOUND", error: "Not found" });
      }
      // Signed out (no token, or one that doesn't verify), a function
      // runs as no one.
      const verified = yield* checkSession(request, env);
      const kind = APP_API_FUNCTIONS[fn.name];
      // Sign-in's bootstrap may run for a WorkOS user with no Teak owner
      // yet, so it runs here, not in a vault.
      const { name } = fn;
      if (isBootstrapFunction(name)) {
        const body = yield* fromPromise(() => request.text());
        return fromReadResponse(
          yield* bootstrapAnswer(env, name, verified?.claims ?? null, body)
        );
      }
      if (kind !== "query" && !servesAppWrite(fn.name)) {
        return appJson(501, notServedBody(fn.name));
      }
      const session = verified
        ? yield* sessionCaller(verified.session, verified.claims)
        : null;
      const teakUserId = sessionTeakUserId(session);
      const body = yield* fromPromise(() => request.text());
      const answer = yield* Vaults.use((vaults) =>
        vaults.call(teakUserId ?? NO_USER_VAULT, (vault, trace) =>
          kind === "query"
            ? vault.serveRead(
                {
                  kind: "app",
                  name: fn.name,
                  body,
                  requestUrl: request.url,
                  session,
                },
                trace
              )
            : vault.serveWrite(
                {
                  kind: "app",
                  name: fn.name,
                  body,
                  requestUrl: request.url,
                  session,
                  teakUserId,
                },
                trace
              )
        )
      );
      return fromReadResponse(answer);
    })
  ),

  ...(["GET", "POST", "PUT", "PATCH", "DELETE"] as const).map((method) =>
    route(method, "/v1/*", ({ env, request }) =>
      Effect.gen(function* () {
        const match = matchPublicApiOperation(
          request.method,
          new URL(request.url).pathname
        );
        if (!match) {
          return v1Answer(404, { code: "NOT_FOUND", error: "No such route" });
        }
        return yield* serveV1({
          env,
          keySet: keySet(env),
          operationId: match.operationId,
          params: match.params,
          request,
        });
      })
    )
  ),
];
