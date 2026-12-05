import type { Doc } from "@teak/convex/_generated/dataModel";
import { resolveSizeBucket } from "@teak/convex/shared/analytics";
import {
  PAGE_ARCHIVE_FAILURE_REASONS,
  pageArchiveFailureFor,
  pageArchiveSkipReason,
} from "@teak/convex/shared/pageArchive";
import {
  mergeProcessingStages,
  stageCompleted,
  stageFailed,
  stageInProgress,
  stagePending,
} from "@teak/convex/shared/processingStatus";
import { normalizeQuoteContent } from "@teak/convex/shared/quoteFormatting";
import { cardTypeStages } from "@teak/files-protocol";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { type CardPatch, patchCard } from "../../writes/cards/cardWrites";
import { refuse, type WriteContext } from "../../writes/context";
import {
  queueBackendEvent,
  queueCardProcessing,
  queueObjectDeletion,
} from "../../writes/outbox";
import { spendLimit } from "../../writes/rateLimits";
import { type GatewayFunctions, gateway } from "../gateway";
import { assertArchivedRawReference, ownerKeyPrefix } from "./linkMetadata";
import { pageArchive } from "./validators";

// The writes of a run's steps (`workflows/steps/*`): a link's saved copy,
// its category, a podcast's audio, the card's type, and the slots that keep
// arXiv and transcription within their limits. The slots spend the vault's
// token buckets (`rateLimits.ts`); arXiv's, one deployment-wide bucket on
// Convex, is each account's own here.

type CardDoc = Doc<"cards">;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

const durationBucket = (ms: number): string => {
  if (ms < 5000) {
    return "<5s";
  }
  if (ms < 30_000) {
    return "5-30s";
  }
  if (ms < 120_000) {
    return "30s-2m";
  }
  return ">2m";
};

/**
 * `recordPageArchive`: the single write path for `pageArchive`. The copy it
 * replaces is deleted unless it is the same object, and so is the
 * extension's snapshot it was made from. A card highlighted since the run
 * began keeps its copy, and the new one is deleted. A snapshot sent after
 * this run read the card stays, and gets a run of its own.
 */
const recordPageArchive = (
  ctx: WriteContext,
  {
    archive,
    cardId,
    durationMs,
    snapshotKey,
  }: {
    archive: z.infer<typeof pageArchive>;
    cardId: string;
    durationMs?: number;
    snapshotKey?: string;
  }
): boolean => {
  const card = cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  if (!archive.storageKey.startsWith(`${ownerKeyPrefix(ctx, card.userId)}/`)) {
    throw refuse(
      "INVALID_STORAGE_KEY",
      "The archive is outside the card owner's storage"
    );
  }
  if (
    pageArchiveSkipReason(card) === "frozen" &&
    card.pageArchive?.storageKey !== archive.storageKey
  ) {
    // Highlighted while this run archived the page: the copy they were made
    // against stays, and this one goes.
    queueObjectDeletion(ctx, archive.storageKey);
    patchCard(ctx, cardId, {
      processingStatus: mergeProcessingStages(card.processingStatus, {
        archive: stageCompleted(ctx.now),
      }),
    });
    return false;
  }
  const previous = card.pageArchive?.storageKey;
  if (previous && previous !== archive.storageKey) {
    queueObjectDeletion(ctx, previous);
  }
  const pending = card.pendingPageSnapshotKey;
  const usedPending = pending !== undefined && pending === snapshotKey;
  if (usedPending) {
    queueObjectDeletion(ctx, pending);
  }
  patchCard(ctx, cardId, {
    pageArchive: archive,
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive: stageCompleted(ctx.now),
    }),
    ...(usedPending
      ? { pendingPageSnapshotKey: undefined, pendingPageSnapshotAt: undefined }
      : {}),
    updatedAt: ctx.now,
  });
  queueBackendEvent(ctx, "page_archived", card.userId, {
    bytes_bucket: resolveSizeBucket(archive.bytes),
    duration_ms_bucket: durationBucket(durationMs ?? 0),
    kind: archive.kind,
    source: archive.source,
  });
  if (pending !== undefined && !usedPending && !card.isDeleted) {
    queueCardProcessing(ctx, cardId, { archiveOnly: true });
  }
  return true;
};

/**
 * `markPageArchiveStage`: in progress or failed; a failure never fails the
 * card. An `http_error`'s status says whether the page is gone or the site
 * refused Teak.
 */
const markPageArchiveStage = (
  ctx: WriteContext,
  {
    cardId,
    httpStatus,
    reason,
    source,
    status,
  }: {
    cardId: string;
    httpStatus?: number;
    reason?: (typeof PAGE_ARCHIVE_FAILURE_REASONS)[number];
    source?: "extension" | "server";
    status: "failed" | "in_progress";
  }
): boolean => {
  const card = cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  const current = card.processingStatus?.archive;
  const failure = pageArchiveFailureFor(reason, httpStatus);
  patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive:
        status === "in_progress"
          ? stageInProgress(ctx.now, current)
          : stageFailed(ctx.now, failure, current),
    }),
  });
  if (status === "failed") {
    queueBackendEvent(ctx, "page_archive_failed", card.userId, {
      reason: failure,
      source: source ?? "server",
      ...(httpStatus === undefined ? {} : { status: httpStatus }),
    });
  }
  return true;
};

/** `updateCategorization`: a link's category and the preview image it found. */
const updateCategorization = (
  ctx: WriteContext,
  {
    cardId,
    metadata,
    previewImage,
  }: {
    cardId: string;
    // biome-ignore lint/suspicious/noExplicitAny: Convex's `v.any()`.
    metadata: any;
    previewImage?: {
      imageHeight: number;
      imageStorageKey: string;
      imageUpdatedAt: number;
      imageWidth: number;
    };
  }
) => {
  const card = cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  const preview = card.metadata?.linkPreview;
  const updatedMetadata = {
    ...(card.metadata || {}),
    linkCategory: metadata,
    ...(previewImage &&
    preview?.status === "success" &&
    !preview.imageStorageKey
      ? { linkPreview: { ...preview, ...previewImage } }
      : {}),
  };
  assertArchivedRawReference(ctx, card, "linkCategory", metadata);
  const committed = patchCard(ctx, cardId, {
    metadata: updatedMetadata as CardPatch["metadata"],
    processingStatus: mergeProcessingStages(card.processingStatus, {
      categorize: stageCompleted(ctx.now, metadata.confidence),
    }),
    updatedAt: ctx.now,
  });
  const archivedRawKey: string | undefined = metadata.rawStorageKey;
  if (
    !committed &&
    archivedRawKey &&
    archivedRawKey !== card.metadata?.linkCategory?.rawStorageKey
  ) {
    queueObjectDeletion(ctx, archivedRawKey);
  }
  return null;
};

/**
 * `trackPodcastAudio`: records (or, once it is deleted, forgets) the episode
 * audio stored for a card's transcription among the card's own objects.
 */
const trackPodcastAudio = (
  ctx: WriteContext,
  { cardId, key, stored }: { cardId: string; key: string; stored: boolean }
): boolean => {
  const card = cardOf(ctx, cardId);
  if (!(card && key.startsWith(`${ownerKeyPrefix(ctx, card.userId)}/`))) {
    return false;
  }
  // Account deletion owns the card's rows; the key is registered to the
  // account, so the deletion removes the object anyway.
  if (ctx.account.deleting) {
    return false;
  }
  const keys = (card.workflowArtifactKeys ?? []).filter(
    (existing) => existing !== key
  );
  ctx.docs.patch(cards, cardId, {
    workflowArtifactKeys: stored ? [...keys, key] : keys,
  });
  return true;
};

/** `recordClassification`: the card's type, and the stages that type runs. */
const recordClassification = (
  ctx: WriteContext,
  {
    cardId,
    confidence,
    type,
  }: { cardId: string; confidence: number; type?: string }
) => {
  const card = cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  if (type === undefined) {
    if (card.processingStatus?.classify?.status !== "completed") {
      patchCard(ctx, cardId, {
        processingStatus: mergeProcessingStages(card.processingStatus, {
          classify: stageCompleted(ctx.now, confidence),
        }),
      });
    }
    return null;
  }
  const stages = cardTypeStages(type);
  const patchData: Record<string, unknown> = {
    type,
    processingStatus: mergeProcessingStages(card.processingStatus, {
      classify: stageCompleted(ctx.now, confidence),
      categorize: stages.categorize
        ? stagePending()
        : stageCompleted(ctx.now, 1),
      metadata: stagePending(),
      renderables: stages.renderables
        ? stagePending()
        : stageCompleted(ctx.now, 1),
    }),
    ...(type === "link" ? { metadataStatus: "pending" } : {}),
  };
  if (card.type === "palette" && type !== "palette") {
    patchData.colors = undefined;
    patchData.colorHexes = undefined;
    patchData.colorHues = undefined;
  }
  if (type === "quote") {
    const normalization = normalizeQuoteContent(card.content ?? "");
    if (normalization.removedQuotes && normalization.text !== card.content) {
      patchData.content = normalization.text;
    }
  }
  patchCard(ctx, cardId, patchData as CardPatch);
  return null;
};

export const STEPS_GATEWAY: GatewayFunctions = {
  "workflows/steps/archive/mutations:recordPageArchive": gateway.mutation(
    z.strictObject({
      archive: pageArchive,
      cardId: convexId(),
      durationMs: z.number().optional(),
      snapshotKey: z.string().optional(),
    }),
    recordPageArchive,
    { guarded: true }
  ),
  "workflows/steps/archive/mutations:markPageArchiveStage": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      httpStatus: z.number().optional(),
      reason: z.enum(PAGE_ARCHIVE_FAILURE_REASONS).optional(),
      source: z.enum(["server", "extension"]).optional(),
      status: z.enum(["in_progress", "failed"]),
    }),
    markPageArchiveStage,
    { guarded: true }
  ),
  "workflows/steps/categorization/mutations:updateCategorization":
    gateway.mutation(
      z.strictObject({
        cardId: convexId(),
        metadata: z.any(),
        previewImage: z
          .strictObject({
            imageHeight: z.number(),
            imageStorageKey: z.string(),
            imageUpdatedAt: z.number(),
            imageWidth: z.number(),
          })
          .optional(),
      }),
      updateCategorization,
      { guarded: true }
    ),
  // arXiv allows one API request every 3 seconds.
  "workflows/steps/categorization/mutations:takeArxivSlot": gateway.mutation(
    z.strictObject({}),
    (ctx) => {
      const status = spendLimit(ctx, "arxivApi", { reserve: true });
      return status.ok ? { retryAfter: status.retryAfter ?? 0 } : null;
    }
  ),
  // One of the owner's podcast transcriptions this hour; false past the limit.
  "workflows/steps/podcast/mutations:takePodcastTranscriptSlot":
    gateway.mutation(
      z.strictObject({ userId: z.string() }),
      (ctx, { userId }) =>
        spendLimit(ctx, "podcastTranscription", { key: userId }).ok
    ),
  "workflows/steps/podcast/mutations:trackPodcastAudio": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      key: z.string(),
      stored: z.boolean(),
    }),
    trackPodcastAudio,
    // Forgetting a deleted file is right whichever run owns the card.
    { guarded: ({ stored }) => stored !== false }
  ),
  "workflows/steps/classificationMutations:recordClassification":
    gateway.mutation(
      z.strictObject({
        cardId: convexId(),
        type: z.string().optional(),
        confidence: z.number(),
      }),
      recordClassification,
      { guarded: true }
    ),
};
