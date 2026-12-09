import { AsyncLocalStorage } from "node:async_hooks";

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
