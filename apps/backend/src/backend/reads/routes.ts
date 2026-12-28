import { matchPublicApiOperation } from "@teak/api/contract";
import { buildPublicApiOpenApi } from "@teak/api/openapi/document";
import { Effect } from "effect";
import { route } from "../../boundary/router";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { authConfig } from "../account/reads";
import type { KeySet } from "../auth/jwksCache";
import type { Env } from "../env";
import {
  forwardMetrics,
  forwardTraces,
  OTLP_METRICS_PATH,
  OTLP_TRACES_PATH,
  otlpCorsHeaders,
} from "../tracing/otlpProxy";
import { gatewayHeaders } from "./v1/envelope";
import { serveV1 } from "./v1/http";
import { v1Answer } from "./v1/operation";

// The `/v1` routes: every operation runs inside the caller's vault.
//
// `/v1` takes API keys, checked against D1, WorkOS Connect tokens and the
// Teak apps' AuthKit session tokens (src/auth/v1Caller.ts). The MCP server
// (src/mcp) runs its tool calls through `serveV1Operation`, as its caller.

/** An empty answer to a CORS preflight. */
const preflight = (headers: () => HeadersInit) => () =>
  Effect.sync(() => new Response(null, { status: 204, headers: headers() }));

export const readRoutes = (keySet: (env: Env) => KeySet) => [
  route("OPTIONS", "/v1/*", preflight(gatewayHeaders)),

  // The apps' trace spans, passed on to PostHog (`tracing/otlpProxy.ts`).
  route("OPTIONS", OTLP_TRACES_PATH, preflight(otlpCorsHeaders)),
  route("POST", OTLP_TRACES_PATH, ({ request }) => forwardTraces(request)),
  route("OPTIONS", OTLP_METRICS_PATH, preflight(otlpCorsHeaders)),
  route("POST", OTLP_METRICS_PATH, ({ request }) => forwardMetrics(request)),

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

  // Store builds older than 1.1.0 ask here for the oldest version that still
  // works, and show "Update Teak". It is all that is left of the API they
  // called; `/v1/auth/config` answers newer builds the same.
  route("POST", "/app/auth/getAuthMode", ({ env }) =>
    Effect.sync(() => v1Answer(200, authConfig({ env })))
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
