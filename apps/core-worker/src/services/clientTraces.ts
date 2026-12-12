import { withExportableAttributes } from "@teak/api/tracing";
import { POSTHOG_INGEST_HOST } from "@teak/shared/posthog";
import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  References,
  Scope,
  Tracer,
} from "effect";
import { FetchHttpClient, Headers, HttpTraceContext } from "effect/http";
import {
  OtlpExporter,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";
import { readSecret, settings, TeakConfig } from "./config";
import type { WaitUntil } from "./errorReporting";

// One trace from a click to the vault, on the Worker's side. An app that
// exports its spans (`traceExport` in `@teak/api/tracing`) sends a sampled
// `traceparent` with each `/v1` call. For that request the Worker's Effect
// spans join the app's trace and go to PostHog over OTLP, with the same
// attribute allow-list the apps use. Every other request keeps the usual
// Workers custom spans, so only traces an app chose to sample are exported.

/** PostHog's OTLP endpoint for traces. */
export const POSTHOG_TRACES_URL = `${POSTHOG_INGEST_HOST}/i/v1/traces`;

export const CORE_WORKER_SERVICE = "teak-core-worker";

/** The app's span a request carries on, if the app sampled its trace. */
export const sampledParent = (
  headers: globalThis.Headers
): Option.Option<Tracer.ExternalSpan> =>
  HttpTraceContext.fromHeaders(Headers.fromInput(headers)).pipe(
    Option.filter((span) => span.sampled)
  );

/** An OTLP tracer whose spans go to PostHog with `token`. */
export const posthogTracerLayer = (
  token: Redacted.Redacted<string>
): Layer.Layer<never> =>
  Layer.effect(
    Tracer.Tracer,
    OtlpTracer.make({
      url: POSTHOG_TRACES_URL,
      headers: { Authorization: `Bearer ${Redacted.value(token)}` },
      // One request's spans leave in one batch, when its scope closes.
      exportInterval: "1 minute",
      resource: { serviceName: CORE_WORKER_SERVICE, attributes: {} },
      sampler: { ratio: 0, parentBased: true },
    }).pipe(Effect.map(withExportableAttributes))
  ).pipe(
    Layer.provide(OtlpExporter.layerFlusher),
    Layer.provide(OtlpSerialization.layerJson),
    Layer.provide(FetchHttpClient.layer)
  );

/** Whether this run's spans are exported in an app's sampled trace. */
export const ClientTrace = Context.Reference<boolean>("teak/ClientTrace", {
  defaultValue: () => false,
});

/**
 * Runs `self` as part of `parent`'s trace, exporting its spans to PostHog
 * with `token`. The export finishes after the answer, through `waitUntil`.
 */
export const exportedUnder =
  (
    parent: Tracer.AnySpan,
    token: Redacted.Redacted<string>,
    waitUntil: WaitUntil
  ) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        posthogTracerLayer(token),
        scope
      );
      return yield* self.pipe(
        Effect.withParentSpan(parent),
        Effect.provideContext(context),
        // The run may be one the Worker left untraced (TRACE_SAMPLE_RATE).
        Effect.provideService(References.TracerEnabled, true),
        Effect.provideService(ClientTrace, true),
        Effect.ensuring(
          Effect.sync(() =>
            waitUntil(Effect.runPromise(Scope.close(scope, Exit.void)))
          )
        )
      );
    });

/**
 * Runs `self` in the trace `headers` carry on, exporting its spans to
 * PostHog, when the app sampled that trace and the Worker has a PostHog
 * token. Otherwise `self` runs as it is.
 */
export const inClientTrace =
  (headers: globalThis.Headers, waitUntil: WaitUntil) =>
  <A, E, R>(
    self: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R | TeakConfig> =>
    Effect.gen(function* () {
      const parent = sampledParent(headers);
      if (Option.isNone(parent)) {
        return yield* self;
      }
      const config = yield* TeakConfig;
      if (Option.isNone(config.posthogProjectToken)) {
        return yield* self;
      }
      return yield* self.pipe(
        exportedUnder(parent.value, config.posthogProjectToken.value, waitUntil)
      );
    });

/**
 * The `traceparent` to hand a vault call, so the vault's spans join the
 * app's trace: only inside an exported trace, else undefined.
 */
export const traceparentForVault: Effect.Effect<string | undefined> =
  Effect.gen(function* () {
    if (!(yield* ClientTrace)) {
      return;
    }
    const span = yield* Effect.option(Effect.currentSpan);
    return Option.match(span, {
      onNone: () => undefined,
      onSome: (current) => `00-${current.traceId}-${current.spanId}-01`,
    });
  });

/**
 * In the vault: runs `self` in the trace `traceparent` names, exporting its
 * spans to PostHog, when there is one and `env` has a PostHog token.
 */
export const inVaultTrace =
  (traceparent: string | undefined, env: object, waitUntil: WaitUntil) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const token = readSecret(env, settings.posthogProjectToken);
    if (!(traceparent && token)) {
      return self;
    }
    const parent = HttpTraceContext.w3c(
      Headers.fromInput({ traceparent })
    ).pipe(Option.filter((span) => span.sampled));
    return Option.isNone(parent)
      ? self
      : self.pipe(exportedUnder(parent.value, Redacted.make(token), waitUntil));
  };
