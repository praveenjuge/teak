import type { Id } from "@teak/api/appApi/model";
import { Data, Effect, Option, Schema } from "effect";
import { consumeMessages, QueueVerdict } from "../boundary/queue";
import { isVaultName, type WorkflowOriginParams } from "../protocol";
import { reportBackgroundError } from "../telemetry";
import { isAiProviderCapacityError } from "../workflows/cardProcessing/aiMetadata";
import {
  type CardJob,
  type CardProcessingDeps,
  createCardProcessingDeps,
} from "../workflows/cardProcessing/context";
import { generateCardMetadata } from "../workflows/cardProcessing/metadata";
import {
  linkScreenshotSteps,
  podcastTranscriptSteps,
} from "../workflows/cardProcessing/tail";
import { isSuperseded } from "../workflows/errors";
import { type BackgroundEnv, workflowOrigin } from "../workflows/runtime";
import {
  causeOf,
  isNonRetryable,
  onceEffectSteps,
  type WorkflowServices,
} from "../workflows/step";
import { withWorkflowTelemetry } from "../workflows/telemetry";

export type AiBackfillMessage = {
  cardId: string;
  rev: number;
} & WorkflowOriginParams;

export const MAX_DELIVERIES = 11;

/**
 * A queued card. The AI backfill runs on effect/workflow now
 * (src/cluster/aiBackfill.ts); this consumer drains what was queued before.
 */
const AiBackfillBody = Schema.Struct({
  cardId: Schema.NonEmptyString,
  rev: Schema.Int,
  vault: Schema.String.pipe(Schema.refine(isVaultName)),
});

/**
 * The queued card, or null for a message without a vault, such as one
 * queued for a backend that is gone.
 */
const readMessage = (body: unknown): AiBackfillMessage | null =>
  Option.getOrNull(Schema.decodeUnknownOption(AiBackfillBody)(body));

export const runMessage = Effect.fn("aiBackfill.card")(function* (
  env: BackgroundEnv,
  message: AiBackfillMessage,
  overrides: Partial<CardProcessingDeps>
) {
  const job: CardJob = {
    cardId: message.cardId as Id<"cards">,
    deps: createCardProcessingDeps(env, workflowOrigin(message), overrides),
    env,
    origin: workflowOrigin(message),
    rev: message.rev,
  };
  const result = yield* withWorkflowTelemetry(env, (telemetry) =>
    generateCardMetadata(job, telemetry, undefined, {
      capacity: "retry",
      restorePendingOnDefer: false,
    })
  );
  if (result.mode === "completed" && result.cardType === "link") {
    // A podcast episode, which card processing left untranscribed while its
    // AI metadata waited, then the screenshot and the text in its images.
    yield* podcastTranscriptSteps(job, onceEffectSteps, {
      keepTranscript: true,
    });
    yield* linkScreenshotSteps(job, onceEffectSteps);
  }
});

/** Card processing failed for a queued card. */
export class AiBackfillFailed extends Data.TaggedError("AiBackfillFailed")<{
  cause: unknown;
}> {}

/** Cards backfilled at once: one, so Workers AI's capacity goes to one card at a time. */
const BACKFILL_CONCURRENCY = 1;

export const handleAiBackfillBatch = (
  batch: MessageBatch<AiBackfillMessage>,
  env: BackgroundEnv,
  overrides: Partial<CardProcessingDeps> = {}
): Effect.Effect<void, never, WorkflowServices> =>
  consumeMessages(
    batch.messages,
    (message) => {
      const body = readMessage(message.body);
      if (!body) {
        return Effect.logError(
          "[aiBackfill] dropped an unreadable message"
        ).pipe(Effect.annotateLogs({ id: message.id }));
      }
      return runMessage(env, body, overrides).pipe(
        Effect.mapError((failure) => new AiBackfillFailed({ cause: failure })),
        Effect.annotateLogs({ "card.id": body.cardId })
      );
    },
    {
      concurrency: BACKFILL_CONCURRENCY,
      onFailure: ({ cause }, message) => {
        // Newer work replaced it, or it can never succeed.
        if (isSuperseded(cause) || isNonRetryable(cause)) {
          return Effect.succeed(QueueVerdict.ack);
        }
        if (isAiProviderCapacityError(cause)) {
          return Effect.succeed(QueueVerdict.retry(60 * message.attempts));
        }
        const retry = Effect.succeed(QueueVerdict.retry());
        return message.attempts >= MAX_DELIVERIES
          ? Effect.promise(() =>
              reportBackgroundError(env, undefined, causeOf(cause), {
                "card.id": (message.body as { cardId?: string }).cardId ?? "",
                task: "ai-backfill",
              }).catch(() => undefined)
            ).pipe(Effect.andThen(retry))
          : retry;
      },
    }
  );
