import { Data, Effect } from "effect";
import { tryCall } from "../boundary/call";

/** Any failure in or around a gate; callers see the original error. */
export class GateFailure extends Data.TaggedError("GateFailure")<{
  cause: unknown;
}> {}

export const gateCall = <A>(run: () => PromiseLike<A> | A) =>
  tryCall({ try: run, catch: (cause) => new GateFailure({ cause }) });

/** Runs a gate's work for a Promise caller, rejecting with the first cause. */
export const runGate = <A>(effect: Effect.Effect<A, GateFailure>) =>
  Effect.runPromise(effect.pipe(Effect.mapError((error) => error.cause)));
