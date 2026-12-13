import type { Doc } from "@teak/api/appApi/model";
import {
  mergeProcessingStages,
  type ProcessingStatus,
} from "@teak/shared/processingStatus";
import { buildColorFacets } from "@teak/shared/utils/colorUtils";
import { type CardPatch, patchCard } from "../../../backend/cards/cardWrites";
import { autoFileCard } from "../../../backend/folders/autoFile";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { storeCardTranscript } from "./textContents";

type CardDoc = Doc<"cards">;

export const colorFields = (colors: CardDoc["colors"]) => {
  const { colorHexes, colorHues } = buildColorFacets(colors);
  return { colors, colorHexes, colorHues };
};

export interface UpdateCardAiArgs {
  aiLanguage?: string;
  aiOcrText?: string;
  aiSummary?: string;
  aiTags?: string[];
  aiTranscript?: string;
  cardId: string;
  ocrCheckedAt?: number;
  processingStatus?: ProcessingStatus;
  visualStyles?: string[];
}

export const updateCardAI = (
  ctx: WriteContext,
  args: UpdateCardAiArgs
): boolean => {
  const {
    cardId,
    processingStatus,
    aiLanguage,
    aiOcrText,
    aiTranscript,
    ...rest
  } = args;
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || ctx.account.deleting) {
    return false;
  }
  const writesAiOutput =
    args.aiTags !== undefined || args.aiSummary !== undefined;
  const updates: CardPatch = {
    ...rest,
    ...(writesAiOutput ? { aiLanguage } : {}),
    ...(aiOcrText === undefined ? {} : { aiOcrText: aiOcrText || undefined }),
    ...(aiTranscript === undefined
      ? {}
      : storeCardTranscript(ctx, card, aiTranscript)),
  };
  const aiDone =
    writesAiOutput ||
    ((aiOcrText !== undefined || aiTranscript !== undefined) &&
      (card.aiTags !== undefined || card.aiSummary !== undefined));
  const filed = aiDone
    ? autoFileCard(
        ctx,
        { ...card, ...updates } as CardDoc,
        aiTranscript || undefined
      )
    : undefined;
  return patchCard(ctx, cardId, {
    ...updates,
    ...(filed?.folderIds
      ? { folderIds: filed.folderIds as CardDoc["folderIds"] }
      : {}),
    ...(filed?.tags ? { tags: filed.tags } : {}),
    ...(processingStatus === undefined
      ? {}
      : {
          processingStatus: mergeProcessingStages(
            card.processingStatus,
            processingStatus
          ),
        }),
    updatedAt: ctx.now,
  });
};

export const updateCardColors = (
  ctx: WriteContext,
  { cardId, colors }: { cardId: string; colors?: CardDoc["colors"] }
): null => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return null;
  }
  patchCard(ctx, cardId, { ...colorFields(colors), updatedAt: ctx.now });
  return null;
};
