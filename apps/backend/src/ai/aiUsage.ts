import { Context, Effect } from "effect";

export interface AiUsageContext {
  cardId?: string;
  userId: string;
}

/**
 * The Teak user (and card) an AI call is for: PostHog's `$ai_generation`
 * names them, and an op carries them across the CORE call.
 */
export const AiUsage = Context.Reference<AiUsageContext | undefined>(
  "teak/AiUsage",
  { defaultValue: () => undefined }
);

export const withAiUsage =
  (context: AiUsageContext) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, AiUsage, context);
