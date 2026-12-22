import { Cause, Effect } from "effect";
import { failureOf } from "../boundary/entry";
import { errorMessage } from "../errors";
import { OpFailure } from "../opFailure";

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
