import type { Doc } from "@teak/convex/_generated/dataModel";
import { mergeProcessingStages } from "@teak/convex/shared/processingStatus";
import { buildColorFacets } from "@teak/convex/shared/utils/colorUtils";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { type CardPatch, patchCard } from "../../writes/cards/cardWrites";
import { autoFileCard } from "../../writes/folders/autoFile";
import { type GatewayFunctions, gateway } from "../gateway";
import { storeCardTranscript } from "./textContents";
import { color, processingStatusObject } from "./validators";

// A card's AI output and colors (`workflows/aiMetadata/mutations.ts`). New
// AI output is when a card is ready for folder rules: it is filed with what
// it now holds in the same write.

type CardDoc = Doc<"cards">;

export const AI_METADATA_GATEWAY: GatewayFunctions = {
  "workflows/aiMetadata/mutations:updateCardAI": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      aiTags: z.array(z.string()).optional(),
      aiSummary: z.string().optional(),
      /** The language of `aiSummary` and `aiTags`; sent with them or not at all. */
      aiLanguage: z.string().optional(),
      aiTranscript: z.string().optional(),
      aiOcrText: z.string().optional(),
      ocrCheckedAt: z.number().optional(),
      visualStyles: z.array(z.string()).optional(),
      processingStatus: processingStatusObject.optional(),
    }),
    (ctx, args) => {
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
        ...(aiOcrText === undefined
          ? {}
          : { aiOcrText: aiOcrText || undefined }),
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
    },
    { guarded: true }
  ),

  "workflows/aiMetadata/mutations:updateCardColors": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      colors: z.array(color).optional(),
    }),
    (ctx, { cardId, colors }) => {
      const card = ctx.docs.get<CardDoc>(cards, cardId);
      if (!card) {
        return null;
      }
      const { colorHexes, colorHues } = buildColorFacets(colors);
      patchCard(ctx, cardId, {
        colors,
        colorHexes,
        colorHues,
        updatedAt: ctx.now,
      });
      return null;
    },
    { guarded: true }
  ),
};
