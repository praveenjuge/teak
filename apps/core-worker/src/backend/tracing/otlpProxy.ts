import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect, Option, Redacted } from "effect";
import {
  FetchHttpClient,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { OtlpProxy } from "effect/observability";
import { TeakConfig } from "../../services";
import { POSTHOG_TRACES_URL } from "../../services/clientTraces";

// `POST /otlp/v1/traces`: the apps' OpenTelemetry spans (`traceExport` in
// `@teak/api/tracing`), passed on to PostHog's OTLP traces endpoint by
// effect/observability's OtlpProxy with the project token added here, so no
// app holds it. OtlpProxy takes only OTLP JSON or protobuf (415 otherwise),
// refuses bodies over 512 KB (413), forwards the body as sent, and answers
// with PostHog's status and Retry-After. The apps drop every span attribute
// that could hold someone's content before they export. A deployment
// without a PostHog token takes the spans and sends nothing.

export const OTLP_TRACES_PATH = "/otlp/v1/traces";

export const OTLP_MAX_BODY_BYTES = 512 * 1024;

/** The preflight and answer headers: any origin may post spans. */
export const otlpCorsHeaders = (): Record<string, string> => ({
  ...PUBLIC_API_CORS_HEADERS,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
});

/** Passes one OTLP export on to PostHog. */
export const forwardTraces = Effect.fn("otlp.forwardTraces")(function* (
  request: Request
) {
  const config = yield* TeakConfig;
  const token = Option.getOrUndefined(config.posthogProjectToken);
  const proxied = token
    ? yield* (yield* OtlpProxy.make({
        baseUrl: POSTHOG_TRACES_URL,
        urls: { traces: POSTHOG_TRACES_URL },
        headers: { authorization: `Bearer ${Redacted.value(token)}` },
        maxBodySize: OTLP_MAX_BODY_BYTES,
      })).traces.pipe(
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
