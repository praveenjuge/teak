/**
 * The first-grid-page timing as an OpenTelemetry metric, in a chunk of its
 * own that loads only after the grid has painted. Each page load records one
 * value in an Effect `Metric.histogram` and exports it once with
 * `OtlpMetrics` (delta temporality: this load's value only) to the Core
 * Worker's OTLP proxy, `POST /api/otlp/v1/metrics`, which adds PostHog's
 * project token (PostHog metrics, open alpha). The `grid_first_page_shown`
 * event carries the same timing with country and device added by PostHog.
 */
import { Effect, Layer, Metric } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  OtlpExporter,
  OtlpMetrics,
  OtlpSerialization,
} from "effect/observability";

export const GRID_FIRST_PAGE_METRIC = "teak.web.grid_first_page";

/** Milliseconds, 100 ms to 20 s, finer where most loads land. */
export const GRID_FIRST_PAGE_BOUNDARIES = [
  100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12_000, 20_000,
] as const;

export const gridFirstPage = Metric.histogram(GRID_FIRST_PAGE_METRIC, {
  description: "Navigation start to the first painted grid page, per load",
  attributes: { unit: "ms" },
  boundaries: GRID_FIRST_PAGE_BOUNDARIES,
});

export interface GridMetricLabels {
  readonly device: "mobile" | "desktop";
  readonly navigation: string;
  readonly view: string;
}

export const metricsUrl = (apiBase: string): string =>
  `${apiBase.replace(/\/+$/, "")}/otlp/v1/metrics`;

/**
 * Records `durationMs` and sends it: the exporter's Scope closes right after
 * the update, and closing it flushes the one export. Its own registry keeps
 * the export to this one histogram.
 */
export const exportGridFirstPage = (options: {
  readonly apiBase: string;
  readonly durationMs: number;
  readonly labels: GridMetricLabels;
  readonly version?: string;
}) =>
  Effect.gen(function* () {
    yield* OtlpMetrics.make({
      url: metricsUrl(options.apiBase),
      resource: {
        serviceName: "teak-web",
        ...(options.version ? { serviceVersion: options.version } : {}),
      },
      temporality: "delta",
      // Only the flush on close sends; no timer runs while the page is open.
      exportInterval: "1 hour",
      shutdownTimeout: "5 seconds",
    });
    yield* Metric.update(
      Metric.withAttributes(gridFirstPage, { ...options.labels }),
      options.durationMs
    );
  }).pipe(
    Effect.scoped,
    Effect.provideService(Metric.MetricRegistry, new Map()),
    Effect.provide(
      Layer.mergeAll(OtlpExporter.layerFlusher, OtlpSerialization.layerJson)
    )
  );

/** The same, with the browser's `fetch`. */
export const sendGridFirstPage = (
  options: Parameters<typeof exportGridFirstPage>[0]
) => exportGridFirstPage(options).pipe(Effect.provide(FetchHttpClient.layer));
