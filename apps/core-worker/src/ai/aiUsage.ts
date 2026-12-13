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
  callback: () => T
): T => storage.run(context, callback);

export const currentAiUsageContext = (): AiUsageContext | undefined =>
  storage.getStore();

export const AiUsage = Context.Reference<AiUsageContext | undefined>(
  "teak/AiUsage",
  { defaultValue: () => undefined }
);

export const withAiUsage =
  (context: AiUsageContext) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, AiUsage, context);

export const aiUsageNow: Effect.Effect<AiUsageContext | undefined> = Effect.gen(
  function* () {
    return (yield* AiUsage) ?? currentAiUsageContext();
  }
);
