import { readSetting, settings } from "../services/config";

/**
 * Whether a card-processing step may call a model. `AI_PAUSED=true` on the
 * Worker (a secret, so changing it needs no deploy) pauses every AI step;
 * paused metadata waits for the AI backfill.
 */
export type AiGate = "allowed" | "paused";
export type AiGateReader = (userId: string) => Promise<AiGate>;

export interface AiGateEnv {
  AI_PAUSED?: string;
}

export const isAiPaused = (env: AiGateEnv): boolean =>
  readSetting(env, settings.aiPaused);

export const createAiGateReader =
  (env: AiGateEnv): AiGateReader =>
  () =>
    Promise.resolve(isAiPaused(env) ? "paused" : "allowed");
