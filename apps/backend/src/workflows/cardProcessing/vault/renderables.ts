import {
  mergeProcessingStages,
  stageFailed,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { FILES_WAVEFORM_BARS } from "../../../protocol";
import { colorFields } from "./aiMetadata";
import { queueCardProcessingFailed } from "./lifecycle";

type CardDoc = Doc<"cards">;
type FileMetadata = NonNullable<CardDoc["fileMetadata"]>;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

const isWaveformBars = (values: number[], count: number) =>
  values.length === count &&
  values.every(
    (value) => Number.isInteger(value) && value >= 0 && value <= 100
  );

export const updateCardMediaFacts = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardId: string;
    duration?: number;
    height?: number;
    waveform?: { detail: number[]; grid: number[] };
    width?: number;
  }
) {
  if (
    args.waveform &&
    !(
      isWaveformBars(args.waveform.grid, FILES_WAVEFORM_BARS.grid) &&
      isWaveformBars(args.waveform.detail, FILES_WAVEFORM_BARS.detail)
    )
  ) {
    return yield* Effect.die(new Error("invalid_waveform"));
  }
  const card = yield* cardOf(ctx, args.cardId);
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
  yield* patchCard(ctx, args.cardId, {
    fileMetadata: { ...current, ...missing },
    updatedAt: ctx.now,
  });
  return null;
});

export const updateCardThumbnail = Effect.fnUntraced(function* (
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
) {
  const card = yield* cardOf(ctx, args.cardId);
  if (!card) {
    return null;
  }
  if ((args.scrubKey === undefined) !== (args.scrub === undefined)) {
    return yield* Effect.die(new Error("scrub_key_and_size_go_together"));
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
  yield* patchCard(ctx, args.cardId, updates);
  return null;
});

export const markCardRenderablesFailed = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, error }: { cardId: string; error: string }
): Effect.fn.Return<null> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  yield* patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      renderables: stageFailed(
        ctx.now,
        error,
        card.processingStatus?.renderables
      ),
    }),
    updatedAt: ctx.now,
  });
  yield* queueCardProcessingFailed(ctx, {
    cardType: card.type,
    errorClass: error,
    stage: "renderables",
    userId: ctx.teakUserId,
  });
  return null;
});

/** An image's size and EXIF, and its colors when it has them, in one write. */
export const updateCardFileMetadata = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cardId,
    colors,
    exif,
    height,
    width,
  }: {
    cardId: string;
    colors?: CardDoc["colors"];
    exif?: FileMetadata["exif"];
    height: number;
    width: number;
  }
): Effect.fn.Return<null> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  yield* patchCard(ctx, cardId, {
    fileMetadata: {
      ...(card.fileMetadata || {}),
      width,
      height,
      ...(exif ? { exif } : {}),
    },
    ...(colors ? colorFields(colors) : {}),
    updatedAt: ctx.now,
  });
  return null;
});

export const updateCardFilePreview = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cardId,
    preview,
  }: { cardId: string; preview: NonNullable<FileMetadata["preview"]> }
): Effect.fn.Return<null> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  yield* patchCard(ctx, cardId, {
    fileMetadata: {
      ...(card.fileMetadata || {}),
      preview: { ...(card.fileMetadata?.preview || {}), ...preview },
    },
    updatedAt: ctx.now,
  });
  return null;
});
