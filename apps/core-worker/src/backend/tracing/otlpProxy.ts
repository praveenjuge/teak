import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect, Option, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { answer } from "../../boundary/route";
import { TeakConfig } from "../../services";
import { POSTHOG_TRACES_URL } from "../../services/clientTraces";

// `POST /otlp/v1/traces`: the apps' OpenTelemetry spans (`traceExport` in
// `@teak/api/tracing`), passed on to PostHog's OTLP traces endpoint with the
// project token added here, so no app holds it. Only OTLP JSON or
// protobuf bodies up to 512 KB pass, and the body goes on as sent: the
// apps drop every span attribute that could hold someone's content before
// they export. A deployment without a PostHog token takes the spans and
// sends nothing.

export const OTLP_TRACES_PATH = "/otlp/v1/traces";

export const OTLP_MAX_BODY_BYTES = 512 * 1024;

const CONTENT_TYPES = new Set(["application/json", "application/x-protobuf"]);

/** The preflight and answer headers: any origin may post spans. */
export const otlpCorsHeaders = (): Record<string, string> => ({
  ...PUBLIC_API_CORS_HEADERS,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
});

const plain = (status: number) =>
  new Response(null, { status, headers: otlpCorsHeaders() });

/** Passes one OTLP export on to PostHog. */
export const forwardTraces = Effect.fn("otlp.forwardTraces")(function* (
  request: Request
) {
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (!(contentType && CONTENT_TYPES.has(contentType))) {
    return yield* answer(plain(415));
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > OTLP_MAX_BODY_BYTES) {
    return yield* answer(plain(413));
  }
  const body = new Uint8Array(
    yield* Effect.promise(() => request.arrayBuffer())
  );
  if (body.byteLength > OTLP_MAX_BODY_BYTES) {
    return yield* answer(plain(413));
  }
  const config = yield* TeakConfig;
  const token = Option.getOrUndefined(config.posthogProjectToken);
  if (!token) {
    return plain(204);
  }
  const http = yield* HttpClient.HttpClient;
  const upstream = yield* http
    .execute(
      HttpClientRequest.post(POSTHOG_TRACES_URL).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.bodyUint8Array(body, contentType)
      )
    )
    .pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.option
    );
  if (Option.isNone(upstream)) {
    return plain(502);
  }
  const headers = new Headers(otlpCorsHeaders());
  const retryAfter = upstream.value.headers["retry-after"];
  if (retryAfter) {
    headers.set("Retry-After", retryAfter);
  }
  return new Response(null, {
    status: upstream.value.status < 300 ? 200 : upstream.value.status,
    headers,
  });
}, Effect.provide(FetchHttpClient.layer));
