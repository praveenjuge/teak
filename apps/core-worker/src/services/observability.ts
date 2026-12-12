import { devToolsBatch } from "@teak/api/devtools";
import { Effect, Layer } from "effect";
import { configProviderLayer, TeakConfig } from "./config";
import { type CryptoServices, cryptoLayer } from "./crypto";
import { errorReporterLayer, type WaitUntil } from "./errorReporting";
import { loggerLayer } from "./logging";
import { TraceEveryRun, tracerLayer } from "./tracing";

/**
 * What every Effect run in the Worker gets: `env`'s vars and secrets as the
 * `ConfigProvider` and as `TeakConfig`, the Workers Logs logger, Effect spans
 * as Workers custom spans, and PostHog as the error reporter. Pass the
 * invocation's `waitUntil` so error reports outlive the response. A runtime
 * built once for many runs (the vault's) passes "per-call" and samples each
 * run with `sampleRun`. Hashing,
 * HMACs and randomness (effect/crypto) come with it.
 */
export const observabilityLayer = (
  env: object,
  waitUntil?: WaitUntil,
  sampling: "per-build" | "per-call" = "per-build"
): Layer.Layer<TeakConfig | CryptoServices> =>
  Layer.mergeAll(
    configProviderLayer(env),
    cryptoLayer,
    TeakConfig.layerFromEnv(env),
    loggerLayer,
    devToolsTracer(env, waitUntil, sampling),
    errorReporterLayer(env, waitUntil)
  );

/**
 * The Workers tracer, mirrored to Effect DevTools in `bun run dev`: the
 * local stack sets `TEAK_DEVTOOLS_URL` to its relay (never deployed), and
 * every run is traced and its spans go there when it ends.
 */
const devToolsTracer = (
  env: object,
  waitUntil: WaitUntil | undefined,
  sampling: "per-build" | "per-call"
) => {
  const relay =
    "TEAK_DEVTOOLS_URL" in env && typeof env.TEAK_DEVTOOLS_URL === "string"
      ? env.TEAK_DEVTOOLS_URL
      : undefined;
  if (relay && waitUntil) {
    return Layer.merge(
      devToolsBatch(relay, waitUntil).pipe(
        Layer.provide(tracerLayer(undefined, 1))
      ),
      Layer.succeed(TraceEveryRun, true)
    );
  }
  return tracerLayer(undefined, sampling === "per-call" ? 1 : undefined);
};

/**
 * The logger and tracer alone, for runs that have no `env` at hand. Their
 * errors still need a boundary with `observabilityLayer` to be reported.
 */
export const baseObservabilityLayer: Layer.Layer<never> = Layer.mergeAll(
  loggerLayer,
  tracerLayer()
);

/**
 * `Effect.runPromise` with the logger and tracer, for code that runs an
 * Effect from a Promise inside an entry point that isn't on Effect yet.
 */
export const runObserved = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, baseObservabilityLayer));
