import { createPostHogBatch } from "@teak/api/posthog";
import {
  Context,
  Effect,
  ErrorReporter,
  Layer,
  Logger,
  ManagedRuntime,
  References,
  Tracer,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { releaseProperties } from "@/lib/posthog-config";
import packageJson from "../../package.json" with { type: "json" };

// The web Worker's one Effect runtime: every request, server function and
// error report runs on it. It gives Effect code the same things the Core
// Worker's boundary does: structured logs Workers Logs indexes, Effect spans
// as Workers custom spans (so the runtime's own fetch and service-binding
// spans nest under them), PostHog as the error reporter, and an HttpClient
// over `fetch`. Settings come from Effect `Config`, which reads
// `process.env`: Workers put the string vars and secrets there, and AuthKit
// reads the same place.

export class WorkerPlatform extends Context.Service<
  WorkerPlatform,
  {
    readonly env: Partial<TeakWebEnv>;
    readonly waitUntil: (promise: Promise<unknown>) => void;
  }
>()("@teak/web/server/WorkerPlatform") {
  /**
   * The real `env` and `waitUntil` from `cloudflare:workers`, imported when
   * the runtime starts so the module also loads under Bun (tests), where the
   * fallback answers: no bindings, and sends that finish on their own.
   */
  static readonly layer = Layer.effect(
    WorkerPlatform,
    Effect.tryPromise(() => import("cloudflare:workers")).pipe(
      Effect.map((workers) =>
        WorkerPlatform.of({
          env: workers.env,
          waitUntil: (promise) => workers.waitUntil(promise),
        })
      ),
      Effect.orElseSucceed(() =>
        WorkerPlatform.of({
          env: {},
          waitUntil: (promise) => {
            Effect.runFork(Effect.ignore(Effect.tryPromise(() => promise)));
          },
        })
      )
    )
  );
}

/** One object per log line, at its console level, as Workers Logs reads it. */
export const loggerLayer: Layer.Layer<never> = Logger.layer([
  Logger.withLeveledConsole(Logger.formatStructured),
]);

/**
 * Effect spans as Workers custom spans (`observability.traces` is on in
 * cloudflare.config.ts). Outside workerd there's no `tracing` API, so the
 * tracer stays Effect's own.
 */
export const tracerLayer: Layer.Layer<never> = Layer.unwrap(
  Effect.tryPromise(() => import("cloudflare:workers")).pipe(
    // A missing export reads as undefined outside workerd, Bun's test mocks
    // included, so check for the tracing API itself.
    Effect.filterOrFail(
      (workers) =>
        typeof Reflect.get(
          new Object(Reflect.get(workers, "tracing")),
          "startSpan"
        ) === "function",
      () => new Error("workerd tracing is unavailable")
    ),
    Effect.flatMap(() =>
      Effect.tryPromise(
        () => import("@effect/platform-cloudflare/CloudflareTracer")
      )
    ),
    // Building it throws where workerd's tracing or AsyncLocalStorage is
    // missing; Effect's own tracer stays then.
    Effect.flatMap((tracer) => Effect.try(() => tracer.make())),
    Effect.map((tracer) => Layer.succeed(Tracer.Tracer, tracer)),
    Effect.orElseSucceed(() => Layer.empty)
  )
);

/**
 * PostHog error tracking as Effect's error reporter. A failure reaches it
 * from `Effect.withErrorReporting` or `ErrorReporter.report`, carrying the
 * fiber's log annotations (method, route) and its trace id. Only a build
 * with analytics carries a token (vite.config.ts), so others send nothing.
 */
export const errorReporterLayer: Layer.Layer<never, never, WorkerPlatform> =
  Layer.unwrap(
    Effect.gen(function* () {
      const platform = yield* WorkerPlatform;
      const reporter = ErrorReporter.make(({ attributes, error, fiber }) => {
        const batch = createPostHogBatch({
          lib: "teak-web-server",
          libVersion: packageJson.version,
          platform: "workers:javascript",
          // Inlined at build time, not a hard-coded token.
          // nosemgrep: codacy.yaml.security.hard-coded-tokens
          token: import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN,
        });
        if (!batch.enabled) {
          return;
        }
        const span = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
        batch.captureException(error, {
          handled: false,
          properties: {
            ...releaseProperties({
              commitSha: import.meta.env.VITE_PUBLIC_COMMIT_SHA,
              version: packageJson.version,
            }),
            ...fiber.getRef(References.CurrentLogAnnotations),
            ...attributes,
            surface: "web",
            worker_version: platform.env.CF_VERSION_METADATA?.id,
            ...(span ? { trace_id: span.traceId } : {}),
          },
        });
        platform.waitUntil(Effect.runPromise(batch.flush));
      });
      return ErrorReporter.layer([reporter]);
    })
  );

export const WebServerLive = Layer.mergeAll(
  loggerLayer,
  tracerLayer,
  FetchHttpClient.layer,
  errorReporterLayer
).pipe(Layer.provideMerge(WorkerPlatform.layer));

export type WebServer = Layer.Success<typeof WebServerLive>;

export const webRuntime = ManagedRuntime.make(WebServerLive);

/**
 * Runs a server-side Effect as a Promise for TanStack Start and AuthKit,
 * which aren't on Effect. A failure rejects with what it squashes to, so a
 * thrown `Response` or redirect still reaches Start as thrown.
 */
export const runWeb = <A, E>(
  effect: Effect.Effect<A, E, WebServer>,
  options?: { readonly signal?: AbortSignal }
): Promise<A> => webRuntime.runPromise(effect, options);
