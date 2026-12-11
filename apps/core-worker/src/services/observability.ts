import { Layer } from "effect";
import { configProviderLayer, TeakConfig } from "./config";
import { errorReporterLayer, type WaitUntil } from "./errorReporting";
import { loggerLayer } from "./logging";
import { tracerLayer } from "./tracing";

/**
 * What every Effect run in the Worker gets: `env`'s vars and secrets as the
 * `ConfigProvider` and as `TeakConfig`, the Workers Logs logger, Effect spans
 * as Workers custom spans, and PostHog as the error reporter. Pass the
 * invocation's `waitUntil` so error reports outlive the response.
 */
export const observabilityLayer = (
  env: object,
  waitUntil?: WaitUntil
): Layer.Layer<TeakConfig> =>
  Layer.mergeAll(
    configProviderLayer(env),
    TeakConfig.layerFromEnv(env),
    loggerLayer,
    tracerLayer(),
    errorReporterLayer(env, waitUntil)
  );

/**
 * The logger and tracer alone, for runs that have no `env` at hand. Their
 * errors still need a boundary with `observabilityLayer` to be reported.
 */
export const baseObservabilityLayer: Layer.Layer<never> = Layer.mergeAll(
  loggerLayer,
  tracerLayer()
);
