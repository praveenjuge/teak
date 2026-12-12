import { Data, Effect } from "effect";
import type { AiError } from "effect/ai";
import { OpFailure } from "../opFailure";
import type { FilesAiGenerationFacts } from "../protocol";
import { runObserved } from "../services/observability";
import { currentAiUsageContext } from "./aiUsage";
import { workersAiFailureOf } from "./models";
import {
  WorkersAi,
  type WorkersAiCall,
  type WorkersAiEnv,
  workersAiThrown,
} from "./workersAi";

/**
 * Workers AI failed a call for a reason that isn't the op's (not configured,
 * bad input, a malformed answer). The op answers INTERNAL and reports
 * `cause`, the error as Workers AI or the parser threw it.
 */
export class AiCallFailed extends Data.TaggedError("AiCallFailed")<{
  readonly cause: unknown;
}> {}

/**
 * One Workers AI call through the `WorkersAi` service, failing the way ops
 * answer: busy or broken is the `ai_capacity` OpFailure (with `aiFacts`),
 * anything else `AiCallFailed`.
 */
export const aiCall = (
  call: WorkersAiCall
): Effect.Effect<unknown, OpFailure | AiCallFailed, WorkersAi> =>
  WorkersAi.use((ai) => ai.run(call)).pipe(
    Effect.mapError((error) => {
      const thrown = workersAiThrown(error, call.aiFacts);
      return thrown instanceof OpFailure
        ? thrown
        : new AiCallFailed({ cause: thrown });
    })
  );

/**
 * What an op answers for a failed `effect/ai` model call (`models.ts`), as
 * `aiCall` does: busy or broken Workers AI is the `ai_capacity` OpFailure
 * (with `aiFacts`), anything else `AiCallFailed` with what Workers AI threw,
 * or the `AiError` itself when Workers AI didn't fail (a malformed answer).
 */
export const aiFailure = (
  error: AiError.AiError,
  aiFacts?: FilesAiGenerationFacts
): OpFailure | AiCallFailed => {
  const failure = workersAiFailureOf(error);
  const thrown = failure ? workersAiThrown(failure, aiFacts) : error;
  return thrown instanceof OpFailure
    ? thrown
    : new AiCallFailed({ cause: thrown });
};

/** Capture the caller before execution can cross a fiber boundary. */
export const provideAi = <A, E>(
  env: WorkersAiEnv,
  effect: Effect.Effect<A, E, WorkersAi>
) => {
  const usage = currentAiUsageContext();
  const ai = WorkersAi.make(env);
  return Effect.provideService(effect, WorkersAi, {
    run: (call) => ai.run(call.usage || !usage ? call : { ...call, usage }),
  });
};

/**
 * Runs an AI op's Effect from async code, with `WorkersAi` for `env` and the
 * caller's AI usage (read now, before the fiber runs) on every call. It
 * throws an OpFailure as it is and any other failure as its `cause`, which is
 * what the op threw before it was an Effect.
 */
export const runAi = <A>(
  env: WorkersAiEnv,
  effect: Effect.Effect<A, OpFailure | { readonly cause: unknown }, WorkersAi>
): Promise<A> =>
  runObserved(
    provideAi(env, effect).pipe(
      Effect.mapError((error) =>
        error instanceof OpFailure ? error : error.cause
      )
    )
  );
