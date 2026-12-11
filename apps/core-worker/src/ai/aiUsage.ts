import { AsyncLocalStorage } from "node:async_hooks";
import { Context, Effect } from "effect";

export interface AiUsageContext {
  cardId?: string;
  userId: string;
}

// The Teak user (and card) an AI call is for: PostHog's `$ai_generation`
// names them, and an op carries them across the CORE call.

const storage = new AsyncLocalStorage<AiUsageContext>();

export const runWithAiUsage = <T>(
  context: AiUsageContext,
  callback: () => Promise<T>
): Promise<T> => storage.run(context, callback);

export const currentAiUsageContext = (): AiUsageContext | undefined =>
  storage.getStore();

/**
 * Whose AI calls an Effect makes: the Effect form of `runWithAiUsage`. An op
 * an Effect runs gets it as its `aiUsage` param (workflows/filesOps.ts).
 */
export const AiUsage = Context.Reference<AiUsageContext | undefined>(
  "teak/AiUsage",
  { defaultValue: () => undefined }
);

/** Runs `effect` with its AI calls counted against `context`. */
export const withAiUsage =
  (context: AiUsageContext) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, AiUsage, context);

/** The current AI usage: the Effect's, else the caller's `runWithAiUsage`. */
export const aiUsageNow: Effect.Effect<AiUsageContext | undefined> = Effect.gen(
  function* () {
    return (yield* AiUsage) ?? currentAiUsageContext();
  }
);
