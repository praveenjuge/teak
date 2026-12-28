import { resolveSizeBucket } from "@teak/shared/telemetry/analytics";
import { cardTypeStages } from "@teak/shared/files/cardProcessing";
import type { LinkCategoryMetadata } from "@teak/shared/cards/linkCategories";
import {
  type PAGE_ARCHIVE_FAILURE_REASONS,
  pageArchiveFailureFor,
  pageArchiveSkipReason,
} from "@teak/shared/cards/pageArchive";
import {
  mergeProcessingStages,
  stageCompleted,
  stageFailed,
  stageInProgress,
  stagePending,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { type CardPatch, patchCard } from "../../../backend/cards/cardWrites";
import { normalizeQuoteContent } from "../../../backend/cards/quoteFormatting";
import type { Doc } from "../../../backend/documents/model";
import type { ReadError } from "../../../backend/reads/appApi";
import { cards } from "../../../backend/vault/schema";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import {
  queueBackendEvent,
  queueCardProcessing,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { spendLimit } from "../../../backend/writes/rateLimits";
import { assertArchivedRawReference, ownerKeyPrefix } from "./linkMetadata";

// The writes of a run's steps (`workflows/steps/*`): a link's saved copy,
// its category, a podcast's audio, the card's type, and the slots that keep
// arXiv and transcription within their limits. The slots spend the vault's
// token buckets (`rateLimits.ts`), so arXiv's limit is per account.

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

export const recordPageArchive = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    archive,
    cardId,
    durationMs,
    snapshotKey,
  }: {
    archive: NonNullable<CardDoc["pageArchive"]>;
    cardId: string;
    durationMs?: number;
    snapshotKey?: string;
  }
): Effect.fn.Return<boolean, ReadError> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  if (
    !archive.storageKey.startsWith(`${ownerKeyPrefix(ctx, ctx.teakUserId)}/`)
  ) {
    return yield* Effect.fail(
      refuse(
        "INVALID_STORAGE_KEY",
        "The archive is outside the card owner's storage"
      )
    );
  }
  if (
    pageArchiveSkipReason(card) === "frozen" &&
    card.pageArchive?.storageKey !== archive.storageKey
  ) {
    yield* queueObjectDeletion(ctx, archive.storageKey);
    yield* patchCard(ctx, cardId, {
      processingStatus: mergeProcessingStages(card.processingStatus, {
        archive: stageCompleted(ctx.now),
      }),
    });
    return false;
  }
  const previous = card.pageArchive?.storageKey;
  if (previous && previous !== archive.storageKey) {
    yield* queueObjectDeletion(ctx, previous);
  }
  const pending = card.pendingPageSnapshotKey;
  const usedPending = pending !== undefined && pending === snapshotKey;
  if (usedPending) {
    yield* queueObjectDeletion(ctx, pending);
  }
  yield* patchCard(ctx, cardId, {
    pageArchive: archive,
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive: stageCompleted(ctx.now),
    }),
    ...(usedPending
      ? { pendingPageSnapshotKey: undefined, pendingPageSnapshotAt: undefined }
      : {}),
    updatedAt: ctx.now,
  });
  yield* queueBackendEvent(ctx, "page_archived", ctx.teakUserId, {
    bytes_bucket: resolveSizeBucket(archive.bytes),
    duration_ms_bucket: durationBucket(durationMs ?? 0),
    kind: archive.kind,
    source: archive.source,
  });
  if (pending !== undefined && !usedPending && !card.isDeleted) {
    yield* queueCardProcessing(ctx, cardId, { archiveOnly: true });
  }
  return true;
});

/**
 * `markPageArchiveStage`: in progress or failed; a failure never fails the
 * card. An `http_error`'s status says whether the page is gone or the site
 * refused Teak.
 */
export const markPageArchiveStage = Effect.fnUntraced(function* (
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
): Effect.fn.Return<boolean> {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return false;
  }
  const current = card.processingStatus?.archive;
  const failure = pageArchiveFailureFor(reason, httpStatus);
  yield* patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive:
        status === "in_progress"
          ? stageInProgress(ctx.now, current)
          : stageFailed(ctx.now, failure, current),
    }),
  });
  if (status === "failed") {
    yield* queueBackendEvent(ctx, "page_archive_failed", ctx.teakUserId, {
      reason: failure,
      source: source ?? "server",
      ...(httpStatus === undefined ? {} : { status: httpStatus }),
    });
  }
  return true;
});

export const updateCategorization = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cardId,
    metadata,
    previewImage,
  }: {
    cardId: string;
    metadata: LinkCategoryMetadata;
    previewImage?: {
      imageHeight: number;
      imageStorageKey: string;
      imageUpdatedAt: number;
      imageWidth: number;
    };
  }
) {
  const card = yield* cardOf(ctx, cardId);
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
  yield* assertArchivedRawReference(ctx, card, "linkCategory", metadata);
  const committed = yield* patchCard(ctx, cardId, {
    metadata: updatedMetadata as CardPatch["metadata"],
    processingStatus: mergeProcessingStages(card.processingStatus, {
      categorize: stageCompleted(ctx.now, metadata.confidence),
    }),
    updatedAt: ctx.now,
  });
  const archivedRawKey = metadata.rawStorageKey;
  if (
    !committed &&
    archivedRawKey &&
    archivedRawKey !== card.metadata?.linkCategory?.rawStorageKey
  ) {
    yield* queueObjectDeletion(ctx, archivedRawKey);
  }
  return null;
});

export const trackPodcastAudio = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, key, stored }: { cardId: string; key: string; stored: boolean }
): Effect.fn.Return<boolean> {
  const card = yield* cardOf(ctx, cardId);
  if (!(card && key.startsWith(`${ownerKeyPrefix(ctx, ctx.teakUserId)}/`))) {
    return false;
  }
  if (ctx.account.deleting) {
    return false;
  }
  const keys = (card.workflowArtifactKeys ?? []).filter(
    (existing) => existing !== key
  );
  yield* ctx.docs.patch(cards, cardId, {
    workflowArtifactKeys: stored ? [...keys, key] : keys,
  });
  return true;
});

export const recordClassification = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cardId,
    confidence,
    type,
  }: { cardId: string; confidence: number; type?: string }
) {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  if (type === undefined) {
    if (card.processingStatus?.classify?.status !== "completed") {
      yield* patchCard(ctx, cardId, {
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
    if (normalization.text !== (card.content ?? "")) {
      patchData.content = normalization.text;
    }
  }
  yield* patchCard(ctx, cardId, patchData as CardPatch);
  return null;
});

/** arXiv allows one API request every 3 seconds. */
export const takeArxivSlot = Effect.fnUntraced(function* (ctx: WriteContext) {
  const status = yield* spendLimit(ctx, "arxivApi", { reserve: true });
  return status.ok ? { retryAfter: status.retryAfter ?? 0 } : null;
});

export const takePodcastTranscriptSlot = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { userId }: { userId: string }
): Effect.fn.Return<boolean> {
  return (yield* spendLimit(ctx, "podcastTranscription", { key: userId })).ok;
});
