import { isVaultName, type WorkflowOriginParams } from "@teak/files-protocol";
import type { Id } from "@teak/shared/model";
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

/**
 * A queued card (`queueAiBackfill`, src/coreBackground.ts), or null for a message
 * without a vault, such as one queued for a backend that is gone.
 */
const readMessage = (body: unknown): AiBackfillMessage | null => {
  const { cardId, rev, vault } = (body ?? {}) as Record<string, unknown>;
  return typeof cardId === "string" &&
    cardId &&
    isVaultName(vault) &&
    typeof rev === "number" &&
    Number.isSafeInteger(rev)
    ? { cardId, rev, vault }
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
    const body = readMessage(message.body);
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
