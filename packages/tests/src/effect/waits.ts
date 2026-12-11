import { Cause, Duration, Effect, Schedule, Schema } from "effect";

// Waiting for the stack to catch up: a card to finish processing, a rename
// to complete, a cold Worker to answer. A wait is a Schedule (backoff from
// 250 ms up to one try a second) bounded by a deadline, around an attempt
// that fails until it's done; an `expect` that throws inside it counts as a
// failed attempt too. When the deadline passes, the wait fails with the
// last attempt's error, named after what it waited for.

export interface WaitOptions {
  /** The longest pause between attempts. 1 second by default. */
  readonly maxInterval?: Duration.Input;
  /** How long to keep trying. 15 seconds by default. */
  readonly timeout?: Duration.Input;
}

/** The pauses between attempts: 250 ms, doubling, capped, until `timeout`. */
export const waitSchedule = (options: WaitOptions = {}) =>
  Schedule.max([
    Schedule.min([
      Schedule.exponential("250 millis"),
      Schedule.spaced(options.maxInterval ?? "1 second"),
    ]),
    Schedule.during(options.timeout ?? "15 seconds"),
  ]);

// A wrapped throw reports as what was thrown.
const failureOf = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  return error instanceof NotYet && error.cause !== undefined
    ? error.cause
    : error;
};

/** An attempt that found the stack not there yet, and why. */
export class NotYet extends Schema.TaggedError<NotYet>()("NotYet", {
  cause: Schema.optional(Schema.Defect()),
  message: Schema.String,
}) {
  /** A thrown error (a failed `expect`) as a failed attempt. */
  static fromThrown(error: unknown): NotYet {
    return new NotYet({
      cause: error,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** A wait that ran out of time: what it waited for and its last failure. */
export class StillWaiting extends Error {
  override readonly name = "StillWaiting";

  constructor(label: string, timeout: Duration.Input, last: unknown) {
    super(
      `${label}: still not there after ${Duration.format(Duration.fromInputUnsafe(timeout))}. Last attempt: ${
        last instanceof Error ? last.message : String(last)
      }`,
      { cause: last }
    );
  }
}

/**
 * Runs `attempt` until it succeeds, retrying failures and thrown assertions
 * on {@link waitSchedule}; after `timeout` it dies with {@link StillWaiting}.
 */
export const eventually = <A, E, R>(
  label: string,
  attempt: Effect.Effect<A, E, R>,
  options: WaitOptions = {}
): Effect.Effect<A, never, R> =>
  attempt.pipe(
    Effect.sandbox,
    Effect.retry(waitSchedule(options)),
    Effect.catch((cause) =>
      Effect.die(
        new StillWaiting(
          label,
          options.timeout ?? "15 seconds",
          failureOf(cause)
        )
      )
    ),
    Effect.withSpan(`wait ${label}`)
  );

/** `effect`'s answer once `done` holds for it, read again on {@link waitSchedule}. */
export const until = <A, E, R>(
  label: string,
  effect: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
  options: WaitOptions = {}
): Effect.Effect<A, never, R> =>
  eventually(
    label,
    Effect.flatMap(effect, (value) =>
      done(value)
        ? Effect.succeed(value)
        : Effect.fail(
            new NotYet({
              message: `not yet: ${String(JSON.stringify(value)).slice(0, 500)}`,
            })
          )
    ),
    options
  );
