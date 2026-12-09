import { cardTypeStages } from "@teak/shared/files/cardProcessing";
import type { Doc } from "@teak/shared/model";
import { pageArchiveSkipReason } from "@teak/shared/pageArchive";
import {
  buildInitialProcessingStatus,
  type ProcessingStageKey,
  type ProcessingStatus,
  stageFailed,
  stagePending,
} from "@teak/shared/processingStatus";
import { cards } from "../../../backend/vault/schema";
import { patchCard } from "../../../backend/writes/cards/cardWrites";
import type { WriteContext } from "../../../backend/writes/context";
import { queueBackendEvent } from "../../../backend/writes/outbox";
import { clearCardTranscript } from "./textContents";

// A card's processing state across runs (`card/processingLifecycle.ts`): the
// fresh state a reset run starts from, and the stages a dead run fails.

type CardDoc = Doc<"cards">;

/** `queueCardProcessingFailed`: the `card_processing_failed` event. */
export const queueCardProcessingFailed = (
  ctx: WriteContext,
  args: {
    cardType?: string;
    errorClass: string;
    stage: string;
    userId?: string;
  }
): void => {
  queueBackendEvent(ctx, "card_processing_failed", args.userId, {
    card_type: args.cardType,
    error_class: args.errorClass,
    stage: args.stage,
  });
};

/**
 * A reset keeps the archive and article stages, since a run that has
 * nothing to archive leaves them alone. Refresh details archives the page
 * again, so for a link it starts over as pending, except on a highlighted
 * link, whose copy stays.
 */
const archiveStageAfterReset = (
  card: CardDoc,
  options: { refresh?: boolean }
): Pick<ProcessingStatus, "archive" | "article"> => {
  if (
    options.refresh === true &&
    cardTypeStages(card.type).archive &&
    pageArchiveSkipReason(card, { refresh: true }) !== "frozen"
  ) {
    return { archive: stagePending(), article: stagePending() };
  }
  const { archive, article } = card.processingStatus ?? {};
  return { ...(archive ? { archive } : {}), ...(article ? { article } : {}) };
};

/**
 * `initializeCardProcessingState`: clears the card's AI output and starts
 * its stages over, for a run that resets it.
 */
export const initializeCardProcessingState = (
  ctx: WriteContext,
  cardId: string,
  options: { refresh?: boolean } = {}
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return false;
  }
  const now = ctx.now;
  const awaitingLinkMetadata =
    card.type === "link" &&
    (options.refresh === true ||
      card.metadata?.linkPreview?.status !== "success");
  patchCard(ctx, cardId, {
    aiTags: undefined,
    aiSummary: undefined,
    aiLanguage: undefined,
    ...clearCardTranscript(ctx, card),
    aiOcrText: undefined,
    ocrCheckedAt: undefined,
    aiBackfillAttempts: undefined,
    processingStatus: buildInitialProcessingStatus({
      archive: archiveStageAfterReset(card, options),
      cardType: card.type,
      classificationStatus: card.processingStatus?.classify ?? stagePending(),
      now,
    }),
    metadataStatus: awaitingLinkMetadata ? "pending" : "completed",
    updatedAt: now,
  });
  return true;
};

const UNFINISHED_STAGE_STATUSES = new Set(["pending", "in_progress"]);

/** `markUnfinishedCardStagesFailed`: the stages still waiting fail. */
export const markUnfinishedCardStagesFailed = (
  ctx: WriteContext,
  context: { cardId: string; stages: readonly ProcessingStageKey[] },
  error: string
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, context.cardId);
  if (!card) {
    return false;
  }
  const now = ctx.now;
  const current: ProcessingStatus = card.processingStatus ?? {};
  const failedStages: ProcessingStatus = {};
  for (const stage of context.stages) {
    const status = current[stage];
    if (status && UNFINISHED_STAGE_STATUSES.has(status.status)) {
      failedStages[stage] = stageFailed(now, error, status);
    }
  }
  if (Object.keys(failedStages).length === 0) {
    return false;
  }
  patchCard(ctx, context.cardId, {
    processingStatus: { ...current, ...failedStages },
    updatedAt: now,
  });
  queueCardProcessingFailed(ctx, {
    cardType: card.type,
    errorClass: error,
    stage: Object.keys(failedStages)[0] ?? "unknown",
    userId: ctx.teakUserId,
  });
  return true;
};
