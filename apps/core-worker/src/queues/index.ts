import { Effect } from "effect";
import type { TeakConfig } from "../services/config";
import type { BackgroundEnv } from "../workflows/runtime";
import { type AiBackfillMessage, handleAiBackfillBatch } from "./aiBackfill";
import {
  handleObjectDeletionBatch,
  handleObjectDeletionDeadLetters,
} from "./objectDeletions";
import { handleR2EventsBatch } from "./r2Events";

/** A queue's role, whichever deployment named it: production, `-dev` or the local stack's `teak-local-`. */
export const queueRole = (queue: string): string =>
  queue.replace(/^teak-(?:e2e-|local-)?/u, "").replace(/-dev$/u, "");

/** A queue's consumer, by its role; a queue no consumer takes is acked. */
export const handleQueueBatch = (
  batch: MessageBatch<unknown>,
  env: BackgroundEnv,
  ctx: ExecutionContext
): Effect.Effect<void, never, TeakConfig> => {
  switch (queueRole(batch.queue)) {
    case "object-deletions":
      return handleObjectDeletionBatch(batch, env);
    case "object-deletions-dlq":
      return handleObjectDeletionDeadLetters(batch, env, ctx);
    case "r2-events":
      return handleR2EventsBatch(batch, env);
    case "ai-backfill":
      return handleAiBackfillBatch(
        batch as MessageBatch<AiBackfillMessage>,
        env
      );
    default:
      return Effect.logError("[queues] no consumer").pipe(
        Effect.annotateLogs({ queue: batch.queue }),
        Effect.andThen(Effect.sync(() => batch.ackAll()))
      );
  }
};
