import { cardTypeStages } from "@teak/shared/files/cardProcessing";
import { pageArchiveSkipReason } from "@teak/shared/cards/pageArchive";
import {
  buildInitialProcessingStatus,
  type ProcessingStageKey,
  type ProcessingStatus,
  stageFailed,
  stagePending,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { queueBackendEvent } from "../../../backend/writes/outbox";
import { clearCardTranscript } from "./textContents";

type CardDoc = Doc<"cards">;

export const queueCardProcessingFailed = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardType?: string;
    errorClass: string;
    stage: string;
    userId?: string;
  }
): Effect.fn.Return<void> {
  yield* queueBackendEvent(ctx, "card_processing_failed", args.userId, {
    card_type: args.cardType,
    error_class: args.errorClass,
    stage: args.stage,
  });
});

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

export const initializeCardProcessingState = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  options: { refresh?: boolean } = {}
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return false;
  }
  const now = ctx.now;
  const awaitingLinkMetadata =
    card.type === "link" &&
    (options.refresh === true ||
      card.metadata?.linkPreview?.status !== "success");
  yield* patchCard(ctx, cardId, {
    aiTags: undefined,
    aiSummary: undefined,
    aiLanguage: undefined,
    ...(yield* clearCardTranscript(ctx, card)),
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
});

const UNFINISHED_STAGE_STATUSES = new Set(["pending", "in_progress"]);

export const markUnfinishedCardStagesFailed = Effect.fnUntraced(function* (
  ctx: WriteContext,
  context: { cardId: string; stages: readonly ProcessingStageKey[] },
  error: string
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, context.cardId);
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
  yield* patchCard(ctx, context.cardId, {
    processingStatus: { ...current, ...failedStages },
    updatedAt: now,
  });
  yield* queueCardProcessingFailed(ctx, {
    cardType: card.type,
    errorClass: error,
    stage: Object.keys(failedStages)[0] ?? "unknown",
    userId: ctx.teakUserId,
  });
  return true;
});
