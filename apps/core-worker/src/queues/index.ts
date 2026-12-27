import { Effect } from "effect";
import type { GlobalDatabase, Vaults } from "../services";
import type { TeakConfig } from "../services/config";
import type { BackgroundEnv } from "../workflows/runtime";
import {
  handleObjectDeletionBatch,
  handleObjectDeletionDeadLetters,
} from "./objectDeletions";
import { handleR2EventsBatch } from "./r2Events";

export const queueRole = (queue: string): string =>
  queue.replace(/^teak-(?:e2e-|local-)?/u, "").replace(/-dev$/u, "");

export const handleQueueBatch = (
  batch: MessageBatch<unknown>,
  env: BackgroundEnv,
  ctx: ExecutionContext
): Effect.Effect<void, never, GlobalDatabase | TeakConfig | Vaults> => {
  switch (queueRole(batch.queue)) {
    case "object-deletions":
      return handleObjectDeletionBatch(batch, env);
    case "object-deletions-dlq":
      return handleObjectDeletionDeadLetters(batch, env, ctx);
    case "r2-events":
      return handleR2EventsBatch(batch, env);
    default:
      return Effect.logError("[queues] no consumer").pipe(
        Effect.annotateLogs({ queue: batch.queue }),
        Effect.andThen(Effect.sync(() => batch.ackAll()))
      );
  }
};
