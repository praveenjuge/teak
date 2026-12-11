import { devToolsWebSocket } from "@teak/api/devtools";
import { traceExport } from "@teak/api/tracing";
import { Layer } from "effect";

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

/**
 * The app's spans in development: mirrored to `bun run dev`'s Effect DevTools
 * relay, on top of the exporter when there is one.
 */
export const webTracing = (options: {
  readonly apiBase?: string | null;
  readonly devTools?: string | null;
  readonly version?: string;
}) => {
  const exporter = options.apiBase
    ? webTraceExport(options.apiBase, options.version)
    : undefined;
  if (!options.devTools) {
    return exporter ?? Layer.empty;
  }
  const devTools = devToolsWebSocket(options.devTools);
  return exporter ? Layer.provideMerge(devTools, exporter) : devTools;
};
