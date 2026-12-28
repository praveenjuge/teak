import type { CardRunStage } from "@teak/shared/files/cardProcessing";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
import {
  mergeProcessingStages,
  type ProcessingStatus,
  stageInProgress,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { type CardPatch, patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";

type CardDoc = Doc<"cards">;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

export const keyPrefixOf = (ctx: WriteContext) =>
  parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX);

export interface LoadedCard {
  card: CardDoc;
  keyPrefix: string;
}

export const getCardForProcessing = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId }: { cardId: string }
): Effect.fn.Return<LoadedCard | null> {
  const card = yield* cardOf(ctx, cardId);
  return card ? { card, keyPrefix: keyPrefixOf(ctx) } : null;
});

export const markStagesInProgress = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, stages }: { cardId: string; stages: readonly CardRunStage[] }
): Effect.fn.Return<boolean> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  const current = card.processingStatus;
  const updates: ProcessingStatus = {};
  for (const stage of stages) {
    updates[stage] = stageInProgress(ctx.now, current?.[stage]);
  }
  return yield* patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(current, updates),
  });
});

export interface UpdateCardProcessingArgs {
  cardId: string;
  metadata?: unknown;
  metadataStatus?: "pending" | "completed" | "failed";
  onlyIfInProgress?: boolean;
  processingStatus: ProcessingStatus;
  type?: CardDoc["type"];
}

export const updateCardProcessing = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: UpdateCardProcessingArgs
): Effect.fn.Return<boolean> {
  const { cardId, type, metadataStatus, metadata, onlyIfInProgress } = args;
  const card = yield* cardOf(ctx, cardId);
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
  yield* patchCard(ctx, cardId, {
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
});
