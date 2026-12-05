import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  mergeProcessingStages,
  type ProcessingStatus,
  stageInProgress,
} from "@teak/convex/shared/processingStatus";
import { CARD_RUN_STAGES, parseFilesKeyPrefix } from "@teak/files-protocol";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { type CardPatch, patchCard } from "../../writes/cards/cardWrites";
import type { WriteContext } from "../../writes/context";
import { type GatewayFunctions, gateway } from "../gateway";
import { cardType, processingStatusObject } from "./validators";

// A run's own reads and its stage marks (`card/processingRpc.ts`) and the
// processing status it writes as it goes (`ai/mutations.ts`).

type CardDoc = Doc<"cards">;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

/** `getR2KeyPrefix`: `""` in production, `dev/` in development. */
export const keyPrefixOf = (ctx: WriteContext) =>
  parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX);

export const PROCESSING_RPC_GATEWAY: GatewayFunctions = {
  "card/processingRpc:getCardForProcessing": gateway.query(
    z.strictObject({ cardId: convexId() }),
    (ctx, { cardId }) => {
      const card = cardOf(ctx, cardId);
      return card ? { card, keyPrefix: keyPrefixOf(ctx) } : null;
    }
  ),

  "card/processingRpc:markStagesInProgress": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      stages: z.array(z.enum(CARD_RUN_STAGES)),
    }),
    (ctx, { cardId, stages }) => {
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
    },
    { guarded: true }
  ),

  "ai/mutations:updateCardProcessing": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      processingStatus: processingStatusObject,
      type: cardType.optional(),
      metadataStatus: z.enum(["pending", "completed", "failed"]).optional(),
      metadata: z.any().optional(),
      onlyIfInProgress: z.boolean().optional(),
    }),
    (ctx, args) => {
      const { cardId, type, metadataStatus, metadata, onlyIfInProgress } = args;
      const card = cardOf(ctx, cardId);
      if (!card) {
        return false;
      }
      const processingStatus: ProcessingStatus = onlyIfInProgress
        ? Object.fromEntries(
            Object.entries(args.processingStatus).filter(
              ([stage]) =>
                card.processingStatus?.[stage as keyof ProcessingStatus]
                  ?.status === "in_progress"
            )
          )
        : args.processingStatus;
      if (onlyIfInProgress && Object.keys(processingStatus).length === 0) {
        return false;
      }
      patchCard(ctx, cardId, {
        ...(type ? { type: type as CardDoc["type"] } : {}),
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
    },
    { guarded: true }
  ),
};
