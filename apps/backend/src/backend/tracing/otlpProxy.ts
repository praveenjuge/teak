import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/service/publicApiHeaders";
import { Effect, Option, Redacted } from "effect";
import {
  FetchHttpClient,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { OtlpProxy } from "effect/observability";
import { TeakConfig } from "../../services";
import {
  POSTHOG_METRICS_URL,
  POSTHOG_TRACES_URL,
} from "../../services/clientTraces";

// `POST /otlp/v1/traces`: the apps' OpenTelemetry spans (`traceExport` in
// `@teak/api/tracing`), and `POST /otlp/v1/metrics`: the web app's real-user
// timings (`apps/web/src/lib/gridMetrics.ts`), passed on to PostHog's OTLP
// endpoints by
// effect/observability's OtlpProxy with the project token added here, so no
// app holds it. OtlpProxy takes only OTLP JSON or protobuf (415 otherwise),
// refuses bodies over 512 KB (413), forwards the body as sent, and answers
// with PostHog's status and Retry-After. The apps drop every span attribute
// that could hold someone's content before they export, and metrics carry
// only low-cardinality labels. A deployment without a PostHog token takes
// the exports and sends nothing.

export const OTLP_TRACES_PATH = "/otlp/v1/traces";
export const OTLP_METRICS_PATH = "/otlp/v1/metrics";

export const OTLP_MAX_BODY_BYTES = 512 * 1024;

export const otlpCorsHeaders = (): Record<string, string> => ({
  ...PUBLIC_API_CORS_HEADERS,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
});

/** Passes one OTLP export (spans or metrics) on to PostHog. */
const forward = (signal: "traces" | "metrics") =>
  Effect.fn(`otlp.forward.${signal}`)(function* (request: Request) {
    const config = yield* TeakConfig;
    const token = Option.getOrUndefined(config.posthogProjectToken);
    const url = signal === "traces" ? POSTHOG_TRACES_URL : POSTHOG_METRICS_URL;
    const proxied = token
      ? yield* (yield* OtlpProxy.make({
          baseUrl: url,
          urls: { [signal]: url },
          headers: { authorization: `Bearer ${Redacted.value(token)}` },
          maxBodySize: OTLP_MAX_BODY_BYTES,
        }))[signal].pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request)
          )
        )
      : HttpServerResponse.empty({ status: 204 });
    return HttpServerResponse.toWeb(
      HttpServerResponse.setHeaders(proxied, otlpCorsHeaders())
    );
  }, Effect.provide(FetchHttpClient.layer));

export const forwardTraces = forward("traces");
export const forwardMetrics = forward("metrics");
