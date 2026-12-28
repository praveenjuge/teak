import { Data, Effect } from "effect";
import type { AiError } from "effect/ai";
import { OpFailure } from "../ops/opFailure";
import type { FilesAiGenerationFacts } from "../protocol";
import { AiUsage } from "./aiUsage";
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

/**
 * Workers AI for `env`, for an op whose Effect needs it. Every call counts
 * against the caller's `AiUsage` unless it names its own.
 */
export const provideAi =
  (env: WorkersAiEnv) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, Exclude<R, WorkersAi>> =>
    Effect.flatMap(AiUsage, (usage) => {
      const ai = WorkersAi.make(env);
      return Effect.provideService(effect, WorkersAi, {
        run: (call) => ai.run(call.usage || !usage ? call : { ...call, usage }),
      });
    });
