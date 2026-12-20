import { type Duration, Effect, Layer, Tracer } from "effect";
import type { HttpClient } from "effect/http";
import {
  OtlpExporter,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";
import { V1TracePropagation } from "./tracePropagation";

export { V1TracePropagation } from "./tracePropagation";

// One trace from a click to the vault: the apps export their Effect spans
// over OTLP, and every `/v1` call they make carries the trace on in a
// `traceparent` header, so the Core Worker's spans join the same trace.
// Spans go to Teak's PostHog project through the Core Worker's OTLP proxy
// (`/otlp/v1/traces`), which adds the project token, so no client holds it.
//
// What a span may carry is an allow-list: methods, statuses, routes, hosts,
// error types and Teak's own `teak.*` keys. URLs, queries, headers and
// anything else a library records are dropped before export, since they
// can hold what people saved or searched for
// (`.agents/runbooks/analytics.md`: never URLs, search text or content).

const KEPT_KEYS = new Set([
  "error.type",
  "exception.type",
  "http.request.method",
  "http.response.status_code",
  "http.route",
  "server.address",
  "server.port",
  "span.kind",
  "url.scheme",
]);

/** Whether a span attribute may leave the device. */
export const isExportableAttribute = (key: string): boolean =>
  KEPT_KEYS.has(key) || key.startsWith("teak.");

/** `tracer`, with every span keeping only exportable attributes. */
export const withExportableAttributes = (
  tracer: Tracer.Tracer
): Tracer.Tracer =>
  Tracer.make({
    span(options) {
      const span = tracer.span(options);
      const attribute = span.attribute.bind(span);
      span.attribute = (key, value) => {
        if (isExportableAttribute(key)) {
          attribute(key, value);
        }
      };
      return span;
    },
    ...(tracer.context ? { context: tracer.context } : {}),
  });

export interface TraceExportOptions {
  /** Extra resource attributes (`deployment.environment`, say). */
  readonly attributes?: Record<string, string>;
  /** Headers each export sends (a proxy's credential). */
  readonly headers?: Record<string, string>;
  /** How long a batch waits before it is sent. 5 seconds by default. */
  readonly interval?: Duration.Input;
  /**
   * The share of traces kept, from 0 to 1, decided per trace from its id,
   * so a trace is kept or dropped whole. A span whose parent came from
   * elsewhere (a `traceparent`) follows that decision instead.
   */
  readonly sampleRate: number;
  readonly serviceName: string;
  readonly serviceVersion?: string;
  /** Where OTLP/JSON traces are posted: `https://…/otlp/v1/traces`. */
  readonly url: string;
}

/**
 * Exports this runtime's sampled Effect spans over OTLP/JSON, keeping only
 * exportable attributes, and turns `/v1` trace propagation on. Needs an
 * `HttpClient` to send with; the exporter's own requests aren't traced.
 */
export const traceExport = (
  options: TraceExportOptions
): Layer.Layer<never, never, HttpClient.HttpClient> =>
  Layer.mergeAll(
    Layer.effect(
      Tracer.Tracer,
      OtlpTracer.make({
        url: options.url,
        headers: options.headers,
        exportInterval: options.interval ?? "5 seconds",
        resource: {
          serviceName: options.serviceName,
          serviceVersion: options.serviceVersion,
          attributes: options.attributes ?? {},
        },
        sampler: { ratio: options.sampleRate, parentBased: true },
      }).pipe(Effect.map(withExportableAttributes))
    ),
    Layer.succeed(V1TracePropagation, true)
  ).pipe(
    Layer.provide(OtlpExporter.layerFlusher),
    Layer.provide(OtlpSerialization.layerJson)
  );
