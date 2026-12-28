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

// The apps' OpenTelemetry spans and the web app's timings, passed on to PostHog
// with the project token added here, so no app holds it. The apps drop every
// span attribute that could hold someone's content before they export. Without
// a PostHog token the exports are taken and nothing is sent.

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
