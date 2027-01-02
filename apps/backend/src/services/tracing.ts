import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Random,
  References,
  Result,
  Tracer,
} from "effect";

// Effect spans as Workers custom spans. The tracer runs each step of a fiber
// with its current span made active, so the runtime's own spans (fetch, R2, D1,
// Durable Object calls) nest under the Effect span that made them.
//
// That costs CPU on every step, so only TRACE_SAMPLE_RATE of runs get the
// tracer. The runtime's own spans and Workers Logs cover every run either way.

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

export class CloudflareSpan extends Tracer.NativeSpan {
  readonly cf: CfSpan;
  /** The runtime wouldn't make this span active, so it isn't asked again. */
  refused = false;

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
    Result.try(() => this.cf.end());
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
 * Runs one step of a fiber with its span active. The runtime can refuse a span,
 * and that must not reach the fiber: Effect turns what a step throws into the
 * next step, which would be refused again, in a loop that never ends.
 */
const runInSpan = (
  withActiveSpan: NonNullable<CfTracing["withActiveSpan"]>,
  span: CloudflareSpan,
  run: () => unknown
): unknown => {
  if (span.refused) {
    return run();
  }
  let step: Result.Result<unknown, unknown> | undefined;
  const active = Result.try(() =>
    withActiveSpan(span.cf, () => {
      step = Result.try(run);
    })
  );
  if (Result.isFailure(active)) {
    span.refused = true;
  }
  return step ? Result.getOrThrowWith(step, (error) => error) : run();
};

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
                ? runInSpan(withActiveSpan, span, run)
                : run()
            ) as never;
          },
        }
      : {}),
  });
};

// The settled answer only, never the pending import: a promise made in one
// request can't settle in another, so a shared pending import left by a request
// that ended early failed every later request in the isolate. Each request
// until the first settles waits on its own import.
let runtimeTracing: { readonly api: CfTracing | undefined } | undefined;

// A dynamic import, so the module loads outside the Workers runtime (Bun
// scripts and tests), where there is no `cloudflare:workers`.
const loadRuntimeTracing: Effect.Effect<CfTracing | undefined> = Effect.suspend(
  () =>
    runtimeTracing
      ? Effect.succeed(runtimeTracing.api)
      : Effect.tryPromise(() => import("cloudflare:workers")).pipe(
          Effect.map((workers) => {
            const api = (workers as { tracing?: CfTracing }).tracing;
            return api && typeof api.startSpan === "function" ? api : undefined;
          }),
          Effect.catch(() => Effect.succeed(undefined)),
          Effect.tap((api) =>
            Effect.sync(() => {
              runtimeTracing = { api };
            })
          )
        )
);

/**
 * The share of runs whose Effect spans become Workers custom spans. Workers
 * can't tell code whether its invocation is head-sampled (`span.isTraced`
 * ignores sampling), so the Worker samples on its own.
 */
export const TRACE_SAMPLE_RATE = 0.05;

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
  random: Effect.Effect<number> = Random.next
): Layer.Layer<never> =>
  Layer.unwrap(
    (api ? Effect.succeed(api) : loadRuntimeTracing).pipe(
      Effect.zipWith(random, (tracing, sample) =>
        sample < rate ? tracerFor(tracing) : untracedLayer
      )
    )
  );

export const TraceEveryRun = Context.Reference<boolean>("teak/TraceEveryRun", {
  defaultValue: () => false,
});

export const sampleRun =
  (random: Effect.Effect<number> = Random.next) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      if ((yield* TraceEveryRun) || (yield* random) < TRACE_SAMPLE_RATE) {
        return yield* self;
      }
      return yield* self.pipe(
        Effect.provideService(References.TracerEnabled, false),
        Effect.provideService(Tracer.Tracer, Tracer.nativeTracer)
      );
    });
