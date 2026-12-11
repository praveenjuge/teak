import { traceExport } from "@teak/api/tracing";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

/** The share of the extension's traces kept. */
export const EXTENSION_TRACE_SAMPLE_RATE = 0.1;

/**
 * Exports a share of the background's Effect spans to the Core Worker's
 * OTLP proxy as service `teak-extension`, only where the extension's
 * telemetry is on (a PostHog token is built in). Elsewhere it adds nothing.
 */
export const extensionTracing = (options: {
  readonly apiBase: string;
  readonly enabled: boolean;
  readonly version: string;
}): Layer.Layer<never> =>
  options.enabled
    ? traceExport({
        sampleRate: EXTENSION_TRACE_SAMPLE_RATE,
        serviceName: "teak-extension",
        serviceVersion: options.version,
        url: `${options.apiBase.replace(/\/+$/, "")}/otlp/v1/traces`,
      }).pipe(Layer.provide(FetchHttpClient.layer))
    : Layer.empty;
