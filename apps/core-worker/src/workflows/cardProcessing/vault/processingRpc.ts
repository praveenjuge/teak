import type { CardRunStage } from "@teak/shared/files/cardProcessing";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import {
  mergeProcessingStages,
  type ProcessingStatus,
  stageInProgress,
} from "@teak/shared/processingStatus";
import { cards } from "../../../backend/vault/schema";
import {
  type CardPatch,
  patchCard,
} from "../../../backend/writes/cards/cardWrites";
import type { WriteContext } from "../../../backend/writes/context";

// A run's own reads and its stage marks (`card/processingRpc.ts`) and the
// processing status it writes as it goes (`ai/mutations.ts`).

type CardDoc = Doc<"cards">;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

/** `getR2KeyPrefix`: `""` in production, `dev/` in development. */
export const keyPrefixOf = (ctx: WriteContext) =>
  parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX);

export interface LoadedCard {
  card: CardDoc;
  keyPrefix: string;
}

export const getCardForProcessing = (
  ctx: WriteContext,
  { cardId }: { cardId: string }
): LoadedCard | null => {
  const card = cardOf(ctx, cardId);
  return card ? { card, keyPrefix: keyPrefixOf(ctx) } : null;
};

export const markStagesInProgress = (
  ctx: WriteContext,
  { cardId, stages }: { cardId: string; stages: readonly CardRunStage[] }
): boolean => {
  const card = cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  const current = card.processingStatus;
  const updates: ProcessingStatus = {};
  for (const stage of stages) {
    updates[stage] = stageInProgress(ctx.now, current?.[stage]);
  }
  return patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(current, updates),
  });
};

export interface UpdateCardProcessingArgs {
  cardId: string;
  metadata?: unknown;
  metadataStatus?: "pending" | "completed" | "failed";
  onlyIfInProgress?: boolean;
  processingStatus: ProcessingStatus;
  type?: CardDoc["type"];
}

export const updateCardProcessing = (
  ctx: WriteContext,
  args: UpdateCardProcessingArgs
): boolean => {
  const { cardId, type, metadataStatus, metadata, onlyIfInProgress } = args;
  const card = cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  const processingStatus: ProcessingStatus = onlyIfInProgress
    ? Object.fromEntries(
        Object.entries(args.processingStatus).filter(
          ([stage]) =>
            card.processingStatus?.[stage as keyof ProcessingStatus]?.status ===
            "in_progress"
        )
      )
    : args.processingStatus;
  if (onlyIfInProgress && Object.keys(processingStatus).length === 0) {
    return false;
  }
  patchCard(ctx, cardId, {
    ...(type ? { type } : {}),
    processingStatus: mergeProcessingStages(
      card.processingStatus,
      processingStatus
    ),
    ...(metadataStatus ? { metadataStatus } : {}),
    ...(metadata === undefined
      ? {}
      : { metadata: metadata as CardPatch["metadata"] }),
    updatedAt: ctx.now,
  });
  return true;
};
