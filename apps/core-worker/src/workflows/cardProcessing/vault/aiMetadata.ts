import type { Doc } from "@teak/shared/model";
import {
  mergeProcessingStages,
  type ProcessingStatus,
} from "@teak/shared/processingStatus";
import { buildColorFacets } from "@teak/shared/utils/colorUtils";
import { cards } from "../../../backend/vault/schema";
import {
  type CardPatch,
  patchCard,
} from "../../../backend/writes/cards/cardWrites";
import type { WriteContext } from "../../../backend/writes/context";
import { autoFileCard } from "../../../backend/writes/folders/autoFile";
import { storeCardTranscript } from "./textContents";

// A card's AI output and colors (`workflows/aiMetadata/mutations.ts`). New
// AI output is when a card is ready for folder rules: it is filed with what
// it now holds in the same write.

type CardDoc = Doc<"cards">;

/** A card's colors and the facets search filters them by. */
export const colorFields = (colors: CardDoc["colors"]) => {
  const { colorHexes, colorHues } = buildColorFacets(colors);
  return { colors, colorHexes, colorHues };
};

export interface UpdateCardAiArgs {
  /** The language of `aiSummary` and `aiTags`; sent with them or not at all. */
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
  // New AI tags or a new summary bring their language, or clear the old
  // one: a stored language always describes the stored output.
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
  // Text that arrives after the AI ran (read from a link's screenshot,
  // or a podcast's transcript) checks the rules again; an early write
  // files nothing.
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
