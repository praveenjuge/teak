import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  References,
  Result,
  Tracer,
} from "effect";

// Effect spans as Workers custom spans. With `observability.traces` on, every
// `Effect.withSpan` / `Effect.fn("name")` shows in the invocation's trace in
// the Cloudflare dashboard, and the Workers runtime's own spans (fetch, R2, D1,
// KV, Durable Object calls) nest under the Effect span that made them: the
// tracer runs each step of a fiber with its current span made active.
//
// That costs CPU on every step, so only TRACE_SAMPLE_RATE of the Worker's
// runs get the tracer. The rest run with tracing off: their spans are no-ops
// and no step goes through the tracer. The runtime's own spans and Workers
// Logs (which carry the invocation's trace ID) cover every run either way.

type CfTracing = Pick<Tracing, "startSpan"> &
  Partial<Pick<Tracing, "withActiveSpan">>;
type CfSpan = Span;
type AttributeValue = boolean | number | string;

const EVALUATE = "~effect/Effect/evaluate";

const attributeValue = (value: unknown): AttributeValue | undefined => {
  switch (typeof value) {
    case "boolean":
    case "number":
    case "string":
      return value;
    case "bigint":
      return value.toString();
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
    default:
      if (value === null) {
        return undefined;
      }
      if (value instanceof Error) {
        return `${value.name}: ${value.message}`;
      }
      return Result.try(() => JSON.stringify(value)).pipe(
        Result.getOrElse(() => String(value))
      );
  }
};

const exceptionOf = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  return { message: String(error), name: "Error" };
};

let ids = 0;
const fallbackId = (length: number) =>
  (++ids).toString(16).padStart(length, "0");

/** An Effect span backed by a Workers custom span. */
export class CloudflareSpan extends Tracer.NativeSpan {
  readonly cf: CfSpan;

  constructor(
    options: ConstructorParameters<typeof Tracer.NativeSpan>[0],
    cf: CfSpan
  ) {
    super(options);
    this.cf = cf;
    const spanContext = Result.try(() => cf.spanContext());
    if (Result.isSuccess(spanContext)) {
      const context = spanContext.success;
      if (context.traceId) {
        this._traceId = context.traceId;
      }
      if (context.spanId) {
        this._spanId = context.spanId;
      }
    } else {
      this._spanId = fallbackId(16);
    }
  }

  override attribute(key: string, value: unknown): void {
    super.attribute(key, value);
    const cfValue = attributeValue(value);
    if (cfValue !== undefined) {
      // A span the runtime already closed takes no attributes.

      Result.try(() => this.cf.setAttribute(key, cfValue));
    }
  }

  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    if (this.status._tag === "Ended") {
      return;
    }
    super.end(endTime, exit);
    Result.try(() => {
      if (Exit.isFailure(exit)) {
        if (!Cause.hasInterruptsOnly(exit.cause)) {
          const exception = exceptionOf(exit.cause);
          this.cf.recordException(exception);
          this.cf.setStatus({ code: "error", message: exception.message });
        }
      } else {
        this.cf.setStatus({ code: "ok" });
      }
    });
    this.cf.end();
  }
}

const startCfSpan = (
  api: CfTracing,
  name: string,
  parent: Option.Option<Tracer.AnySpan>
): CfSpan => {
  const parentSpan = Option.getOrUndefined(parent);
  if (parentSpan instanceof CloudflareSpan && api.withActiveSpan) {
    return api.withActiveSpan(parentSpan.cf, () => api.startSpan(name));
  }
  return api.startSpan(name);
};

/**
 * The tracer over `api` (the runtime's `tracing`). Unsampled spans and a
 * runtime without custom spans fall back to Effect's own in-memory spans.
 */
export const makeCloudflareTracer = (api: CfTracing): Tracer.Tracer => {
  const withActiveSpan = api.withActiveSpan?.bind(api);
  return Tracer.make({
    span(options) {
      if (!options.sampled) {
        return new Tracer.NativeSpan(options);
      }
      const cfResult = Result.try(() =>
        startCfSpan(api, options.name, options.parent)
      );
      if (Result.isFailure(cfResult)) {
        return new Tracer.NativeSpan(options);
      }
      const cf: CfSpan = cfResult.success;
      return new CloudflareSpan(options, cf);
    },
    ...(withActiveSpan
      ? {
          context: (primitive, fiber) => {
            const span = (fiber as { currentSpanLocal?: Tracer.Span })
              .currentSpanLocal;
            const run = () =>
              (
                primitive as unknown as Record<
                  typeof EVALUATE,
                  (fiber: unknown) => unknown
                >
              )[EVALUATE].call(primitive, fiber);
            return (
              span instanceof CloudflareSpan
                ? withActiveSpan(span.cf, run)
                : run()
            ) as never;
          },
        }
      : {}),
  });
};

let runtimeTracing: Promise<CfTracing | undefined> | undefined;

// A dynamic import, so the module loads outside the Workers runtime (Bun
// scripts and tests), where there is no `cloudflare:workers`.
const loadRuntimeTracing = (): Promise<CfTracing | undefined> => {
  runtimeTracing ??= Effect.runPromise(
    Effect.tryPromise(() => import("cloudflare:workers")).pipe(
      Effect.map((workers) => {
        const api = (workers as { tracing?: CfTracing }).tracing;
        return api && typeof api.startSpan === "function" ? api : undefined;
      }),
      Effect.catch(() => Effect.succeed(undefined))
    )
  );
  return runtimeTracing;
};

/**
 * The share of runs whose Effect spans become Workers custom spans. Workers
 * can't tell code whether its invocation is head-sampled (`span.isTraced`
 * ignores sampling), so the Worker samples on its own.
 */
export const TRACE_SAMPLE_RATE = 0.05;

/**
 * Tracing off: spans are no-ops and steps skip the tracer. It sets both
 * references, as `tracerFor` does, so a run given the logger twice (a
 * boundary and its bindings) follows the inner choice whole.
 */
export const untracedLayer: Layer.Layer<never> = Layer.mergeAll(
  Layer.succeed(References.TracerEnabled, false),
  Layer.succeed(Tracer.Tracer, Tracer.nativeTracer)
);

const tracerFor = (api: CfTracing | undefined): Layer.Layer<never> =>
  api
    ? Layer.mergeAll(
        Layer.succeed(References.TracerEnabled, true),
        Layer.succeed(Tracer.Tracer, makeCloudflareTracer(api))
      )
    : Layer.empty;

/**
 * Effect spans as Workers custom spans, where the runtime has them, for
 * `rate` of the runs that build it; the rest run untraced. Without `api`,
 * it uses the runtime's `tracing` from `cloudflare:workers`.
 */
export const tracerLayer = (
  api?: CfTracing,
  rate = TRACE_SAMPLE_RATE,
  random: () => number = Math.random
): Layer.Layer<never> =>
  Layer.unwrap(
    (api ? Effect.succeed(api) : Effect.promise(loadRuntimeTracing)).pipe(
      Effect.map((tracing) =>
        random() < rate ? tracerFor(tracing) : untracedLayer
      )
    )
  );

/** Whether every run is traced: `bun run dev` with Effect DevTools sets it. */
export const TraceEveryRun = Context.Reference<boolean>("teak/TraceEveryRun", {
  defaultValue: () => false,
});

/**
 * `self` traced in `TRACE_SAMPLE_RATE` of calls, for a runtime built once and
 * used for many runs (the vault's, built when it wakes): its layer traces
 * every run (`tracerLayer` at rate 1), and this turns tracing off for the
 * rest, so the rate holds per call rather than per wake.
 */
export const sampleRun =
  (random: () => number = Math.random) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      if ((yield* TraceEveryRun) || random() < TRACE_SAMPLE_RATE) {
        return yield* self;
      }
      return yield* self.pipe(
        Effect.provideService(References.TracerEnabled, false),
        Effect.provideService(Tracer.Tracer, Tracer.nativeTracer)
      );
    });
