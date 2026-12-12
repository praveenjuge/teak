import {
  Cause,
  Context,
  Effect,
  ErrorReporter,
  type Layer,
  Option,
  Redacted,
  References,
  Tracer,
} from "effect";
import { createWorkerBatch, workerEventProperties } from "../workerBatch";
import { envConfigProvider, settings } from "./config";
import { loggable } from "./logging";

// Effect's own ErrorReporter, sending to PostHog error tracking. A failure
// reaches it from `Effect.withErrorReporting` at an entry point's boundary or
// from `ErrorReporter.report`. Attach PostHog properties to an error with
// `ErrorReporter.attributes` (or `withReportAttributes`); the fiber's log
// annotations and its span's trace id ride along too.

type Properties = Record<string, unknown>;

/** Where a report's network send is handed so the invocation waits for it. */
export type WaitUntil = (promise: Promise<unknown>) => void;

const MAX_STRING = 256;

const property = (value: unknown): unknown => {
  const plain = loggable(value);
  return typeof plain === "string" && plain.length > MAX_STRING
    ? plain.slice(0, MAX_STRING)
    : plain;
};

const propertiesOf = (record: Readonly<Properties>): Properties =>
  Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, property(value)])
  );

/** `error` with PostHog properties its report carries. */
export const withReportAttributes = <E>(
  error: E,
  attributes: Properties
): E => {
  if (typeof error === "object" && error !== null) {
    const existing = ErrorReporter.getAttributes(error);
    Object.defineProperty(error, ErrorReporter.attributes, {
      configurable: true,
      enumerable: false,
      value: { ...existing, ...attributes },
      writable: true,
    });
  }
  return error;
};

/**
 * Reports each failure to PostHog as a `$exception`, under the Worker's own
 * library name. No token (local dev) means no reporter.
 */
export const postHogReporter = (
  token: Redacted.Redacted | undefined,
  waitUntil: WaitUntil
): ErrorReporter.ErrorReporter | undefined => {
  if (!token) {
    return undefined;
  }
  const env = { POSTHOG_PROJECT_TOKEN: Redacted.value(token) };
  return ErrorReporter.make(({ attributes, error, fiber, severity }) => {
    const batch = createWorkerBatch(env);
    if (!batch.enabled) {
      return;
    }
    const span = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
    batch.captureException(error, {
      properties: workerEventProperties({
        ...propertiesOf(fiber.getRef(References.CurrentLogAnnotations)),
        ...propertiesOf(attributes),
        ...(severity === "Info" ? {} : { "error.severity": severity }),
        ...(span?.sampled ? { trace_id: span.traceId } : {}),
      }),
    });
    waitUntil(Effect.runPromise(batch.flush));
  });
};

/**
 * The PostHog reporter for `env` (its `POSTHOG_PROJECT_TOKEN`) as the only
 * error reporter. Without a `waitUntil` the send runs on its own.
 */
export const errorReporterLayer = (
  env: object,
  waitUntil?: WaitUntil
): Layer.Layer<never> => {
  const token = Effect.runSync(
    settings.posthogProjectToken.parse(envConfigProvider(env))
  );
  const reporter = postHogReporter(
    Option.getOrUndefined(token),
    waitUntil ??
      ((promise) => {
        promise.catch(() => undefined);
      })
  );
  return ErrorReporter.layer(reporter ? [reporter] : []);
};

/**
 * Reports `error` through the reporters in `layer` and resolves once every
 * send has finished, for code that isn't on Effect yet.
 */
export const reportError = (
  env: object,
  error: unknown,
  attributes: Properties,
  waitUntil?: WaitUntil
): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sends: Promise<unknown>[] = [];
      const failure = withReportAttributes(
        error instanceof Error ? error : new Error(String(error)),
        attributes
      );
      yield* ErrorReporter.report(Cause.die(failure)).pipe(
        Effect.provide(
          errorReporterLayer(env, (promise) => {
            sends.push(promise);
            waitUntil?.(promise);
          })
        )
      );
      if (!waitUntil) {
        yield* Effect.forEach(sends, (send) => Effect.promise(() => send), {
          concurrency: 4,
          discard: true,
        });
      }
    })
  );
