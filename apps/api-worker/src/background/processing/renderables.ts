import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  mergeProcessingStages,
  stageFailed,
} from "@teak/convex/shared/processingStatus";
import { FILES_WAVEFORM_BARS } from "@teak/files-protocol";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { patchCard } from "../../writes/cards/cardWrites";
import type { WriteContext } from "../../writes/context";
import { type GatewayFunctions, gateway } from "../gateway";
import { queueCardProcessingFailed } from "./lifecycle";
import { filePreviewFacts, imageExif } from "./validators";

// What a run learns from a card's file (`workflows/steps/renderables/
// mutations.ts`): its size, preview facts, media facts and thumbnail.

type CardDoc = Doc<"cards">;
type FileMetadata = NonNullable<CardDoc["fileMetadata"]>;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

const isWaveformBars = (values: number[], count: number) =>
  values.length === count &&
  values.every(
    (value) => Number.isInteger(value) && value >= 0 && value <= 100
  );

/** `updateCardMediaFacts`: fills in the facts the file didn't have yet. */
const updateCardMediaFacts = (
  ctx: WriteContext,
  args: {
    cardId: string;
    duration?: number;
    height?: number;
    waveform?: { detail: number[]; grid: number[] };
    width?: number;
  }
) => {
  if (
    args.waveform &&
    !(
      isWaveformBars(args.waveform.grid, FILES_WAVEFORM_BARS.grid) &&
      isWaveformBars(args.waveform.detail, FILES_WAVEFORM_BARS.detail)
    )
  ) {
    throw new Error("invalid_waveform");
  }
  const card = cardOf(ctx, args.cardId);
  if (!card) {
    return null;
  }
  const current: FileMetadata = card.fileMetadata || {};
  const missing = {
    ...(args.waveform &&
      current.waveform === undefined && { waveform: args.waveform }),
    ...(args.duration !== undefined &&
      current.duration === undefined && { duration: args.duration }),
    ...(args.width !== undefined &&
      current.width === undefined && { width: args.width }),
    ...(args.height !== undefined &&
      current.height === undefined && { height: args.height }),
  };
  if (Object.keys(missing).length === 0) {
    return null;
  }
  patchCard(ctx, args.cardId, {
    fileMetadata: { ...current, ...missing },
    updatedAt: ctx.now,
  });
  return null;
};

/** `updateCardThumbnail`: the thumbnail, its scrub strip, and their facts. */
const updateCardThumbnail = (
  ctx: WriteContext,
  args: {
    cardId: string;
    duration?: number;
    originalHeight?: number;
    originalWidth?: number;
    scrub?: { frameHeight: number; frameWidth: number; frames: number };
    scrubKey?: string;
    thumbnailKey: string;
  }
) => {
  const card = cardOf(ctx, args.cardId);
  if (!card) {
    return null;
  }
  if ((args.scrubKey === undefined) !== (args.scrub === undefined)) {
    throw new Error("scrub_key_and_size_go_together");
  }
  const updates: {
    fileMetadata?: FileMetadata;
    scrubKey?: string;
    thumbnailKey: string;
    updatedAt: number;
  } = {
    thumbnailKey: args.thumbnailKey,
    ...(args.scrubKey !== undefined && { scrubKey: args.scrubKey }),
    updatedAt: ctx.now,
  };
  const hasFacts =
    args.originalWidth !== undefined ||
    args.originalHeight !== undefined ||
    args.scrub !== undefined ||
    (args.duration !== undefined && card.fileMetadata?.duration === undefined);
  if (hasFacts) {
    updates.fileMetadata = {
      ...(card.fileMetadata || {}),
      ...(args.originalWidth !== undefined && { width: args.originalWidth }),
      ...(args.originalHeight !== undefined && {
        height: args.originalHeight,
      }),
      ...(args.scrub !== undefined && { scrub: args.scrub }),
      ...(args.duration !== undefined &&
        card.fileMetadata?.duration === undefined && {
          duration: args.duration,
        }),
    };
  }
  patchCard(ctx, args.cardId, updates);
  return null;
};

export const RENDERABLES_GATEWAY: GatewayFunctions = {
  "workflows/steps/renderables/mutations:markCardRenderablesFailed":
    gateway.mutation(
      z.strictObject({ cardId: convexId(), error: z.string() }),
      (ctx, { cardId, error }) => {
        const card = cardOf(ctx, cardId);
        if (!card) {
          return null;
        }
        patchCard(ctx, cardId, {
          processingStatus: mergeProcessingStages(card.processingStatus, {
            renderables: stageFailed(
              ctx.now,
              error,
              card.processingStatus?.renderables
            ),
          }),
          updatedAt: ctx.now,
        });
        queueCardProcessingFailed(ctx, {
          cardType: card.type,
          errorClass: error,
          stage: "renderables",
          userId: card.userId,
        });
        return null;
      },
      { guarded: true }
    ),

  "workflows/steps/renderables/mutations:updateCardFileMetadata":
    gateway.mutation(
      z.strictObject({
        cardId: convexId(),
        width: z.number(),
        height: z.number(),
        exif: imageExif.optional(),
      }),
      (ctx, { cardId, exif, height, width }) => {
        const card = cardOf(ctx, cardId);
        if (!card) {
          return null;
        }
        patchCard(ctx, cardId, {
          fileMetadata: {
            ...(card.fileMetadata || {}),
            width,
            height,
            ...(exif ? { exif } : {}),
          },
          updatedAt: ctx.now,
        });
        return null;
      },
      { guarded: true }
    ),

  "workflows/steps/renderables/mutations:updateCardMediaFacts":
    gateway.mutation(
      z.strictObject({
        cardId: convexId(),
        duration: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        waveform: z
          .strictObject({
            grid: z.array(z.number()),
            detail: z.array(z.number()),
          })
          .optional(),
      }),
      updateCardMediaFacts,
      { guarded: true }
    ),

  "workflows/steps/renderables/mutations:updateCardFilePreview":
    gateway.mutation(
      z.strictObject({ cardId: convexId(), preview: filePreviewFacts }),
      (ctx, { cardId, preview }) => {
        const card = cardOf(ctx, cardId);
        if (!card) {
          return null;
        }
        patchCard(ctx, cardId, {
          fileMetadata: {
            ...(card.fileMetadata || {}),
            preview: { ...(card.fileMetadata?.preview || {}), ...preview },
          },
          updatedAt: ctx.now,
        });
        return null;
      },
      { guarded: true }
    ),

  "workflows/steps/renderables/mutations:updateCardThumbnail": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      thumbnailKey: z.string(),
      originalWidth: z.number().optional(),
      originalHeight: z.number().optional(),
      scrubKey: z.string().optional(),
      scrub: z
        .strictObject({
          frames: z.number(),
          frameWidth: z.number(),
          frameHeight: z.number(),
        })
        .optional(),
      duration: z.number().optional(),
    }),
    updateCardThumbnail,
    { guarded: true }
  ),
};
