import {
  Cause,
  Context,
  Effect,
  type Layer,
  Logger,
  type LogLevel,
  References,
  Tracer,
} from "effect";

// Every Worker log line goes through Effect's Logger. Workers Logs indexes a
// logged object's fields, so each line is one object: `message`, `level`,
// the log annotations and the fields passed with the message, the open log
// spans' durations, the failure (if any) and the current span's trace ids.

type Fields = Record<string, unknown>;

const MAX_STRING = 2048;

const isPlainObject = (value: unknown): value is Fields =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Error) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/** An error as plain fields Workers Logs can index. */
export const errorFields = (error: Error): Fields => ({
  name: error.name,
  message: error.message,
  ...(error.stack ? { stack: error.stack.slice(0, MAX_STRING) } : {}),
  ...("_tag" in error && typeof error._tag === "string"
    ? { tag: error._tag }
    : {}),
  ...(error.cause === undefined ? {} : { cause: loggable(error.cause) }),
});

/** A value as something JSON can carry: errors become their fields. */
export const loggable = (value: unknown, depth = 0): unknown => {
  if (value instanceof Error) {
    return depth > 3 ? String(value) : errorFields(value);
  }
  if (typeof value === "string") {
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return depth > 3
      ? "[array]"
      : value.map((item) => loggable(item, depth + 1));
  }
  if (isPlainObject(value)) {
    if (depth > 3) {
      return "[object]";
    }
    const out: Fields = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = loggable(item, depth + 1);
    }
    return out;
  }
  return value;
};

const consoleFor = (level: LogLevel.LogLevel) => {
  switch (level) {
    case "Fatal":
    case "Error":
      return console.error;
    case "Warn":
      return console.warn;
    case "Debug":
    case "Trace":
      return console.debug;
    default:
      return console.log;
  }
};

/** The structured record one log call writes. */
export const logRecord = (
  options: Logger.Options<unknown>
): Fields & { level: string; message: string } => {
  const { cause, date, fiber, logLevel, message } = options;
  const parts = Array.isArray(message) ? message : [message];
  const texts: string[] = [];
  const fields: Fields = {};
  const extras: unknown[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      texts.push(part);
    } else if (isPlainObject(part)) {
      Object.assign(fields, part);
    } else if (part instanceof Error) {
      fields.error = part;
    } else if (part !== undefined) {
      extras.push(part);
    }
  }
  const record: Fields & { level: string; message: string } = {
    message: texts.join(" "),
    level: logLevel.toLowerCase(),
  };
  for (const [key, value] of Object.entries(
    fiber.getRef(References.CurrentLogAnnotations)
  )) {
    record[key] = loggable(value);
  }
  for (const [key, value] of Object.entries(fields)) {
    record[key] = loggable(value);
  }
  if (extras.length > 0) {
    record.details = loggable(extras.length === 1 ? extras[0] : extras);
  }
  const spans = fiber.getRef(References.CurrentLogSpans);
  if (spans.length > 0) {
    const now = date.getTime();
    record.spans = Object.fromEntries(
      spans.map(([label, start]) => [label, now - start])
    );
  }
  if (cause.reasons.length > 0) {
    record.failure = Cause.pretty(cause).slice(0, MAX_STRING);
  }
  // An untraced run's spans are no-ops; Workers Logs still carry its trace.
  const span = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
  if (span?.sampled) {
    record.trace_id = span.traceId;
    record.span_id = span.spanId;
  }
  return record;
};

/** Writes each record to the console at its level, as Workers Logs reads it. */
export const WorkersLogger = Logger.make((options) => {
  consoleFor(options.logLevel)(logRecord(options));
});

/** Replaces Effect's default logger with `WorkersLogger`. */
export const loggerLayer: Layer.Layer<never> = Logger.layer([WorkersLogger]);

const write =
  (level: "Debug" | "Info" | "Warn" | "Error") =>
  (message: string, ...details: unknown[]): void => {
    Effect.runSync(
      Effect.logWithLevel(level)(message, ...details).pipe(
        Effect.provide(loggerLayer)
      )
    );
  };

/**
 * The same logger for code that isn't on Effect yet: `log.warn(message,
 * fields)`, where plain objects are merged in as fields and an `Error` is
 * logged as `error`. Inside an Effect use `Effect.logWarning(message,
 * fields)` and friends, with `Effect.annotateLogs` for shared fields.
 */
export const log = {
  debug: write("Debug"),
  error: write("Error"),
  info: write("Info"),
  warn: write("Warn"),
};
