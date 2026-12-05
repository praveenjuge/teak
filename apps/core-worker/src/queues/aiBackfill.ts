import { internal } from "@teak/convex/_generated/api";
import type { Id } from "@teak/convex/_generated/dataModel";
import { isVaultName, type WorkflowOriginParams } from "@teak/files-protocol";
import { allowedConvexSiteUrl } from "../convexRpc";
import { errorMessage } from "../errors";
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
  onceSteps,
  podcastTranscriptSteps,
} from "../workflows/cardProcessing/tail";
import { isSuperseded } from "../workflows/errors";
import { type BackgroundEnv, workflowOrigin } from "../workflows/runtime";
import { withWorkflowTelemetry } from "../workflows/telemetry";

export type AiBackfillMessage = {
  cardId: string;
  rev: number;
} & WorkflowOriginParams;

export const MAX_DELIVERIES = 11;

export const enqueueAiBackfill = async (
  env: BackgroundEnv,
  origin: WorkflowOriginParams,
  overrides: Partial<CardProcessingDeps> = {}
): Promise<number> => {
  const queue = env.AI_BACKFILL;
  if (!queue) {
    throw new Error("ai_backfill_queue_missing");
  }
  const { convex } = createCardProcessingDeps(env, origin, overrides);
  const { cards, exhausted } = await convex.mutation(
    internal.ai.backfill.claimAiBackfillCards,
    {}
  );
  if (exhausted > 0) {
    console.warn("[aiBackfill] gave up on cards after repeated failures", {
      exhausted,
    });
  }
  if (cards.length > 0) {
    try {
      await queue.sendBatch(
        cards.map(
          ({
            cardId,
            rev,
          }: {
            cardId: string;
            rev: number;
          }): MessageSendRequest<AiBackfillMessage> => ({
            body: { cardId, rev, ...origin },
          })
        )
      );
    } catch (error) {
      await convex
        .mutation(internal.ai.backfill.releaseAiBackfillCards, {
          cardIds: cards.map(({ cardId }: { cardId: Id<"cards"> }) => cardId),
        })
        .catch((releaseError: unknown) => {
          console.error("[aiBackfill] could not release claimed cards", {
            error: errorMessage(releaseError),
          });
        });
      throw error;
    }
  }
  return cards.length;
};

const readMessage = (
  env: BackgroundEnv,
  body: unknown
): AiBackfillMessage | null => {
  const { cardId, convexSiteUrl, rev, vault } = (body ?? {}) as Record<
    string,
    unknown
  >;
  const origin: WorkflowOriginParams | null = isVaultName(vault)
    ? { vault }
    : ((url) => (url ? { convexSiteUrl: url } : null))(
        allowedConvexSiteUrl(env, convexSiteUrl)
      );
  return typeof cardId === "string" &&
    cardId &&
    origin &&
    typeof rev === "number" &&
    Number.isSafeInteger(rev)
    ? { cardId, rev, ...origin }
    : null;
};

const runMessage = async (
  env: BackgroundEnv,
  message: AiBackfillMessage,
  overrides: Partial<CardProcessingDeps>
): Promise<void> => {
  const job: CardJob = {
    cardId: message.cardId as Id<"cards">,
    deps: createCardProcessingDeps(env, workflowOrigin(message), overrides),
    env,
    origin: workflowOrigin(message),
    rev: message.rev,
  };
  const result = await withWorkflowTelemetry(env, (telemetry) =>
    generateCardMetadata(job, telemetry, undefined, {
      capacity: "retry",
      restorePendingOnDefer: false,
    })
  );
  if (result.mode === "completed" && result.cardType === "link") {
    // A podcast episode, which card processing left untranscribed while its
    // AI metadata waited, then the screenshot and the text in its images.
    await podcastTranscriptSteps(job, onceSteps, { keepTranscript: true });
    await linkScreenshotSteps(job, onceSteps);
  }
};

export const handleAiBackfillBatch = async (
  batch: MessageBatch<AiBackfillMessage>,
  env: BackgroundEnv,
  overrides: Partial<CardProcessingDeps> = {}
): Promise<void> => {
  for (const message of batch.messages) {
    const body = readMessage(env, message.body);
    if (!body) {
      console.error("[aiBackfill] dropped an unreadable message", {
        id: message.id,
      });
      message.ack();
      continue;
    }
    try {
      await runMessage(env, body, overrides);
      message.ack();
    } catch (error) {
      if (
        isSuperseded(error) ||
        (error instanceof Error && error.name === "NonRetryableError")
      ) {
        message.ack();
        continue;
      }
      if (isAiProviderCapacityError(error)) {
        message.retry({ delaySeconds: 60 * message.attempts });
        continue;
      }
      if (message.attempts >= MAX_DELIVERIES) {
        await reportBackgroundError(env, undefined, error, {
          "card.id": body.cardId,
          task: "ai-backfill",
        }).catch(() => undefined);
      }
      message.retry();
    }
  }
};
