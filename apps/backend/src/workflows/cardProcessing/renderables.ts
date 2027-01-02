import { inferFileFormat } from "@teak/shared/files/fileFormats";
import {
  stageCompleted,
  stageFailed,
} from "@teak/shared/cards/processingStatus";
import { Clock, Effect } from "effect";
import { errorMessage } from "../../errors";
import type { FilesOp, FilesOpParams, FilesOpResult } from "../../ops/ops";
import type {
  FilesAnimationPaletteResult,
  FilesPdfThumbnailResult,
  FilesVideoFrameResult,
} from "../../protocol";
import { isBackendUnavailable } from "../backend";
import { isRetryableFilesError, whileRendererBusy } from "../filesOps";
import { causeOf, isNonRetryable, StepFailed } from "../step";
import {
  type CardJob,
  cardWrites,
  ensureObjectOwnership,
  ensureObjectsOwnership,
  type LoadedCard,
  loadAndMark,
  loadCard,
  objectKey,
} from "./context";
import { buildFilePreviewFactsForKey, recordMediaFacts } from "./files";
import { hasKnownTinyImageDimensions } from "./imageAnalysisKey";

type RenderingOutcome<T> =
  { data: T; kind: "ok" } | { kind: "declined"; reason: string };

type RenderingOp = Extract<
  FilesOp,
  | "capture-screenshot"
  | "extract-animation-palette"
  | "extract-video-frame"
  | "render-pdf-thumbnail"
>;

const runRendering = <Op extends RenderingOp>(
  job: CardJob,
  op: Op,
  params: FilesOpParams<Op>
) =>
  job.deps.filesOp({ op, params }).pipe(
    whileRendererBusy,
    Effect.map((outcome): RenderingOutcome<FilesOpResult<Op>> =>
      outcome.kind === "ok"
        ? outcome
        : {
            kind: "declined",
            reason: `${outcome.code.toLowerCase()}:${outcome.message}`,
          }
    )
  );

interface PartResult {
  error?: string;
  generated: boolean;
  retryable?: boolean;
  /** The video has no soundtrack, so there is nothing to transcribe. */
  silent?: true;
  success: boolean;
}

const done: PartResult = { generated: false, success: true };

const updateColors = (job: CardJob, palette: string[]) =>
  cardWrites(job).updateCardColors({
    cardId: job.cardId,
    colors: palette.map((hex) => ({ hex })),
  });

const unlessStale =
  <A, B>(orElse: (error: unknown) => Effect.Effect<B>) =>
  <E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | B, E, R> =>
    effect.pipe(
      Effect.catch((error) =>
        isNonRetryable(error) ? Effect.fail(error) : orElse(error)
      )
    );

const renderFailed = (job: CardJob, label: string) => (error: unknown) => {
  const message = errorMessage(error);
  return Effect.logWarning(label, { cardId: job.cardId, error: message }).pipe(
    Effect.as<PartResult>({
      error: message,
      generated: false,
      retryable: true,
      success: false,
    })
  );
};

const analyzeImage = (job: CardJob, { card }: LoadedCard) => {
  const sourceKey = card.fileKey;
  if (!sourceKey || card.type !== "image") {
    return Effect.succeed(done);
  }
  return Effect.gen(function* () {
    const outcome = yield* job.deps.filesOp({
      op: "analyze-image",
      params: { sourceKey },
    });
    if (outcome.kind !== "ok") {
      return {
        error: "files_worker_image_analysis_unavailable",
        generated: false,
        success: false,
      } satisfies PartResult;
    }
    // The size, EXIF and colors land in one write.
    const withColors =
      outcome.data.palette.length > 0 &&
      !hasKnownTinyImageDimensions(outcome.data);
    yield* cardWrites(job).updateCardFileMetadata({
      cardId: job.cardId,
      height: outcome.data.height,
      width: outcome.data.width,
      ...(outcome.data.exif ? { exif: outcome.data.exif } : {}),
      ...(withColors
        ? { colors: outcome.data.palette.map((hex) => ({ hex })) }
        : {}),
    });
    return done;
  }).pipe(
    // An R2 or Images hiccup, or a backend call that never arrived, says
    // nothing about the image: the step retries it rather than fail the stage.
    unlessStale((failure) => {
      const error = causeOf(failure);
      return Effect.succeed<PartResult>({
        error: "files_worker_image_analysis_failed",
        generated: false,
        retryable: isRetryableFilesError(error) || isBackendUnavailable(error),
        success: false,
      });
    })
  );
};

const roundedSeconds = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * 1000) / 1000
    : undefined;

const generateVideoThumbnail = Effect.fn(function* (
  job: CardJob,
  loaded: LoadedCard
) {
  const { card } = loaded;
  if (card.type !== "video" || !card.fileKey) {
    return done;
  }
  if (card.thumbnailKey) {
    return done;
  }
  const thumbnailKey = objectKey(job, loaded, {
    cardId: job.cardId,
    role: "thumbnail",
  });
  const scrubKey =
    card.scrubKey ??
    objectKey(job, loaded, { cardId: job.cardId, role: "scrub" });
  yield* ensureObjectsOwnership(job, job.origin.vault, [
    thumbnailKey,
    scrubKey,
  ]);
  const rendered = yield* runRendering(job, "extract-video-frame", {
    destinationKey: thumbnailKey,
    scrubDestinationKey: scrubKey,
    sourceKey: card.fileKey,
  }).pipe(
    Effect.map((outcome) => ({ outcome })),
    Effect.catch(
      renderFailed(job, "[renderables/video] Frame extraction failed")
    )
  );
  if (!("outcome" in rendered)) {
    return rendered;
  }
  const { outcome } = rendered;
  if (outcome.kind === "declined") {
    yield* Effect.logInfo("[renderables/video] Renderer declined", {
      cardId: job.cardId,
      reason: outcome.reason,
    });
    return {
      error: `video_thumbnail_declined:${outcome.reason}`,
      generated: false,
      retryable: false,
      success: false,
    } satisfies PartResult;
  }
  const frame: FilesVideoFrameResult = outcome.data;
  const duration = roundedSeconds(
    frame.durationSeconds ?? frame.facts?.durationSeconds
  );
  yield* cardWrites(job).updateCardThumbnail({
    cardId: job.cardId,
    thumbnailKey,
    ...(frame.originalWidth !== null && {
      originalWidth: frame.originalWidth,
    }),
    ...(frame.originalHeight !== null && {
      originalHeight: frame.originalHeight,
    }),
    ...(frame.scrub && { scrub: frame.scrub, scrubKey }),
    ...(duration !== undefined && { duration }),
  });
  if (frame.palette?.length) {
    yield* updateColors(job, frame.palette);
  }
  return {
    generated: true,
    success: true,
    ...(frame.facts?.hasAudio === false ? { silent: true } : {}),
  } satisfies PartResult;
});

const extractAnimationPalette = Effect.fn(function* (
  job: CardJob,
  { card }: LoadedCard
) {
  if (
    card.type !== "video" ||
    !card.fileKey ||
    (card.colors?.length ?? 0) > 0 ||
    hasKnownTinyImageDimensions(card.fileMetadata)
  ) {
    return done;
  }
  const rendered = yield* runRendering(job, "extract-animation-palette", {
    sourceKey: card.fileKey,
  }).pipe(
    Effect.map((outcome) => ({ outcome })),
    Effect.catch(renderFailed(job, "[renderables/animation] Palette failed"))
  );
  if (!("outcome" in rendered)) {
    return rendered;
  }
  const { outcome } = rendered;
  if (outcome.kind === "declined") {
    yield* Effect.logInfo("[renderables/animation] Renderer declined", {
      cardId: job.cardId,
      reason: outcome.reason,
    });
    return done;
  }
  const result: FilesAnimationPaletteResult = outcome.data;
  if (result.palette.length > 0) {
    yield* updateColors(job, result.palette);
  }
  return done;
});

const generateFilePreview = (job: CardJob, { card }: LoadedCard) => {
  const fileName = card.fileMetadata?.fileName;
  const sourceKey = card.fileKey;
  if (!(sourceKey && fileName)) {
    return Effect.void;
  }
  const format = inferFileFormat({
    fileName,
    mimeType: card.fileMetadata?.mimeType,
  });
  if (!format) {
    return Effect.void;
  }
  return Effect.gen(function* () {
    const preview = yield* buildFilePreviewFactsForKey(job, sourceKey, format);
    if (preview) {
      yield* cardWrites(job).updateCardFilePreview({
        cardId: job.cardId,
        preview,
      });
    }
  }).pipe(unlessStale(() => Effect.void));
};

const generatePdfThumbnail = Effect.fn(function* (
  job: CardJob,
  loaded: LoadedCard
) {
  const { card } = loaded;
  if (
    card.type !== "document" ||
    !card.fileKey ||
    card.fileMetadata?.mimeType !== "application/pdf"
  ) {
    return done;
  }
  if (card.thumbnailKey) {
    return done;
  }
  const thumbnailKey = objectKey(job, loaded, {
    cardId: job.cardId,
    role: "thumbnail",
  });
  yield* ensureObjectOwnership(job, job.origin.vault, thumbnailKey);
  const rendered = yield* runRendering(job, "render-pdf-thumbnail", {
    destinationKey: thumbnailKey,
    sourceKey: card.fileKey,
  }).pipe(
    Effect.map((outcome) => ({ outcome })),
    Effect.catch(renderFailed(job, "[renderables/pdf] Page render failed"))
  );
  if (!("outcome" in rendered)) {
    return rendered;
  }
  const { outcome } = rendered;
  if (outcome.kind === "declined") {
    yield* Effect.logInfo("[renderables/pdf] Renderer declined", {
      cardId: job.cardId,
      reason: outcome.reason,
    });
    return {
      error: `pdf_thumbnail_declined:${outcome.reason}`,
      generated: false,
      retryable: false,
      success: false,
    } satisfies PartResult;
  }
  const page: FilesPdfThumbnailResult = outcome.data;
  yield* cardWrites(job).updateCardThumbnail({
    cardId: job.cardId,
    originalHeight: page.height,
    originalWidth: page.width,
    thumbnailKey,
  });
  return { generated: true, success: true } satisfies PartResult;
});

export interface RenderablesResult {
  mode: "completed" | "skipped";
  silentVideo?: true;
  success: boolean;
  thumbnailGenerated: boolean;
}

export const generateRenderables = Effect.fn(
  "cardProcessing.generateRenderables"
)(function* (job: CardJob, cardType: string) {
  const loaded = yield* loadAndMark(job, ["renderables"]);
  if (!loaded) {
    return {
      mode: "skipped",
      success: true,
      thumbnailGenerated: false,
    } satisfies RenderablesResult;
  }
  const { card } = loaded;

  let thumbnailGenerated = false;
  let silentVideo = false;
  let succeeded = true;
  let failureReason: string | undefined;
  const handle = (result: PartResult) => {
    if (!result.success) {
      succeeded = false;
      failureReason ??= result.error || "thumbnail_generation_failed";
      return;
    }
    if (result.generated) {
      thumbnailGenerated = true;
    }
  };
  const failIfRetryable = (result: PartResult) =>
    !result.success && result.retryable
      ? Effect.fail(
          new StepFailed({
            message: `renderables_retryable:${result.error ?? "thumbnail_generation_failed"}`,
          })
        )
      : Effect.void;

  const fileName = card.fileMetadata?.fileName;
  const format = fileName
    ? (inferFileFormat({ fileName, mimeType: card.fileMetadata?.mimeType }) ??
      inferFileFormat({ fileName }))
    : null;
  const isGif = format?.id === "gif";

  if (cardType === "image" && card.fileKey) {
    const result = yield* analyzeImage(job, loaded);
    yield* failIfRetryable(result);
    handle(result);
  }
  if (cardType === "video" && card.fileKey && !isGif) {
    const result = yield* generateVideoThumbnail(job, loaded);
    yield* failIfRetryable(result);
    if (!result.generated) {
      yield* recordMediaFacts(job, card, "video");
    }
    silentVideo = result.silent === true;
    handle(result);
  }
  if (cardType === "video" && card.fileKey && isGif) {
    const result = yield* extractAnimationPalette(job, loaded);
    yield* failIfRetryable(result);
    handle(result);
  }
  if (cardType === "document" && card.fileKey) {
    yield* generateFilePreview(job, loaded);
  }
  if (
    cardType === "document" &&
    card.fileKey &&
    card.fileMetadata?.mimeType === "application/pdf"
  ) {
    const result = yield* generatePdfThumbnail(job, loaded);
    yield* failIfRetryable(result);
    handle(result);
  }

  const now = yield* Clock.currentTimeMillis;
  const saved = yield* cardWrites(job).updateCardProcessing({
    cardId: job.cardId,
    processingStatus: {
      renderables: succeeded
        ? stageCompleted(now, 0.95)
        : stageFailed(
            now,
            failureReason ?? "renderables_failed",
            card.processingStatus?.renderables
          ),
    },
  });
  return {
    mode: saved === false ? "skipped" : "completed",
    success: saved === false ? true : succeeded,
    thumbnailGenerated,
    ...(silentVideo ? { silentVideo } : {}),
  } satisfies RenderablesResult;
});

export const extractPaletteFromImage = Effect.fn(
  "cardProcessing.extractPaletteFromImage"
)(function* (job: CardJob) {
  const loaded = yield* loadCard(job);
  const card = loaded?.card;
  const sourceKey = card?.fileKey;
  if (card?.type !== "image" || !sourceKey) {
    return;
  }
  if (
    (Array.isArray(card.colors) && card.colors.length > 0) ||
    hasKnownTinyImageDimensions(card.fileMetadata)
  ) {
    return;
  }
  yield* Effect.gen(function* () {
    const outcome = yield* job.deps.filesOp({
      op: "analyze-image",
      params: { sourceKey },
    });
    if (outcome.kind !== "ok") {
      return;
    }
    const { exif, height, palette, width } = outcome.data;
    if (
      !Array.isArray(palette) ||
      palette.length === 0 ||
      hasKnownTinyImageDimensions({ height, width })
    ) {
      return;
    }
    yield* cardWrites(job).updateCardFileMetadata({
      cardId: job.cardId,
      height,
      width,
      ...(exif ? { exif } : {}),
    });
    yield* updateColors(job, palette);
  }).pipe(unlessStale(() => Effect.void));
});
