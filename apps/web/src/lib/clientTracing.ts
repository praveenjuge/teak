import { traceExport } from "@teak/api/tracing";

/**
 * The browser's span exporter (`traceExport` from `@teak/api/tracing`), in a
 * chunk of its own: a share of traces goes to the Core Worker's OTLP proxy
 * as service `teak-web`, so one trace runs from a click to the vault.
 */

/** The share of traces kept. */
export const WEB_TRACE_SAMPLE_RATE = 0.05;

export const webTraceExport = (apiBase: string, version?: string) =>
  traceExport({
    sampleRate: WEB_TRACE_SAMPLE_RATE,
    serviceName: "teak-web",
    ...(version ? { serviceVersion: version } : {}),
    url: `${apiBase.replace(/\/+$/, "")}/otlp/v1/traces`,
  });
