import { Cause, Effect, Schedule } from "effect";
import { failureOf } from "../boundary/entry";
import { errorMessage } from "../errors";
import { OpFailure } from "../ops/opFailure";

const thrownBy = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  return error instanceof OpFailure ? error : failureOf(cause);
};

/**
 * What a failing Effect failed with, as the boundary reports it: the error a
 * tagged failure wraps, or a defect. Fails the test when it succeeds.
 */
export const failed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.sandbox, Effect.flip, Effect.map(thrownBy));

/** The message of what a failing Effect failed with. */
export const failureText = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(failed(effect), errorMessage);

/** Waits until `ready`, checking every few ms; dies after 4 seconds. */
export const until = (ready: () => boolean): Effect.Effect<void> =>
  Effect.suspend(() =>
    ready() ? Effect.void : Effect.fail("not yet" as const)
  ).pipe(
    Effect.retry(Schedule.spaced("5 millis")),
    Effect.timeout("4 seconds"),
    Effect.orDie
  );
