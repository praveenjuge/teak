import { Effect, type Scope } from "effect";
import { specFailure } from "./failure";

/**
 * Runs an Effect in its own Scope for a caller that wants a Promise: a spec
 * that needs no stack (hermetic, docs), a route handler, `expect.poll`. It
 * builds no harness, unlike `runSpec`; a typed failure is reported the same.
 */
export const runPage = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.catch((error) => Effect.die(specFailure(error)))
    )
  );
