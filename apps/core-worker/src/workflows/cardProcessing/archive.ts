import {
  PAGE_ARCHIVE_ROLE,
  type PageArchiveFailureReason,
  type PageArchiveSkip,
  pageArchiveSkipReason,
} from "@teak/shared/pageArchive";
import { Effect } from "effect";
import { normalizeUrl } from "../../linkPreview/url";
import { isSuperseded } from "../errors";
import type { StepConfig } from "../runtime";
import { StepFailed } from "../step";
import {
  type CardJob,
  cardWrites,
  loadCard,
  objectKey,
  StorageWriteDenied,
} from "./context";

const ARCHIVE_ATTEMPTS = 4;
/** Tries from this one on build a lean copy (`lean` on `archive-page`). */
const LEAN_ARCHIVE_FROM_ATTEMPT = 3;

/**
 * Three retries, 30 seconds apart: what fails here is a busy or missing
 * fetcher, or a site that is briefly down or busy. A page that can't be had
 * is a result, not an error.
 */
export const ARCHIVE_STEP: StepConfig = {
  retries: {
    backoff: "constant",
    delay: "30 seconds",
    limit: ARCHIVE_ATTEMPTS - 1,
  },
  timeout: "5 minutes",
};

/** A site's answer that often turns into the page on a later try. */
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export type ArchiveOutcome =
  | { reason: PageArchiveSkip | "card_missing"; status: "skipped" }
  | { reason: PageArchiveFailureReason; status: "failed" }
  | { kind: "full" | "text_only"; status: "archived" };

const markStage = (
  job: CardJob,
  args: {
    httpStatus?: number;
    reason?: PageArchiveFailureReason;
    source?: "extension" | "server";
    status: "failed" | "in_progress";
  }
) => cardWrites(job).markPageArchiveStage({ cardId: job.cardId, ...args });

/**
 * The stage failed for good: the step ran out of retries. A step that never
 * got as far as marking the stage in progress (the backend unreachable while it
 * read the card) leaves it pending, and the run still reports complete, so
 * nothing else would ever close it.
 */
export const markArchiveFailed = Effect.fn("cardProcessing.markArchiveFailed")(
  function* (job: CardJob) {
    const loaded = yield* loadCard(job);
    const status = loaded?.card.processingStatus?.archive?.status;
    if (!loaded || (status !== "pending" && status !== "in_progress")) {
      return null;
    }
    yield* markStage(job, {
      reason: "unreachable",
      source: loaded.card.pendingPageSnapshotKey ? "extension" : "server",
      status: "failed",
    });
    return null;
  }
);

/**
 * The "archive page" step: a link's saved copy, from the page the extension
 * sent or the one Teak fetches. The output key carries the run's revision,
 * so a retry rewrites the same object and an older run's object is never the
 * newer one's. It is registered to the account before it is written, and
 * deleted again when the card moved on before the copy was recorded.
 */
export const archivePage = Effect.fn("cardProcessing.archivePage")(function* (
  job: CardJob,
  attempt: number
) {
  const loaded = yield* loadCard(job);
  if (!loaded) {
    return { reason: "card_missing", status: "skipped" } as ArchiveOutcome;
  }
  const { card } = loaded;
  const skip = pageArchiveSkipReason(card, { refresh: job.refresh });
  if (skip) {
    return { reason: skip, status: "skipped" } as ArchiveOutcome;
  }
  const url = card.url as string;
  const snapshotKey = card.pendingPageSnapshotKey;
  const startedAt = Date.now();
  const destinationKey = objectKey(job, loaded, {
    cardId: job.cardId,
    fileName: "archive.html",
    objectId: `r${job.rev}`,
    role: PAGE_ARCHIVE_ROLE,
  });
  // The stage's in-progress mark and the copy's registration, in one call.
  const registered = yield* cardWrites(job).startPageArchive({
    cardId: job.cardId,
    key: destinationKey,
    userId: job.origin.vault,
  });
  if (!registered) {
    return yield* new StorageWriteDenied({
      message: "account_storage_write_denied",
    });
  }
  const outcome = yield* job.deps.filesOp({
    op: "archive-page",
    params: {
      capturedAt: startedAt,
      destinationKey,
      url: normalizeUrl(url),
      ...(job.refresh ? { fresh: true } : {}),
      ...(attempt >= LEAN_ARCHIVE_FROM_ATTEMPT ? { lean: true } : {}),
      ...(snapshotKey ? { snapshotKey } : {}),
    },
  });
  const source = snapshotKey ? "extension" : "server";
  if (outcome.kind === "declined") {
    const reason: PageArchiveFailureReason =
      outcome.code === "PAYLOAD_TOO_LARGE" ? "too_large" : "archive_error";
    yield* markStage(job, { reason, source, status: "failed" });
    return { reason, status: "failed" } as ArchiveOutcome;
  }
  const result = outcome.data;
  if (!result.stored) {
    const { reason, status: httpStatus } = result;
    if (
      httpStatus !== undefined &&
      TRANSIENT_HTTP_STATUSES.has(httpStatus) &&
      attempt < ARCHIVE_ATTEMPTS
    ) {
      // The step tries again in 30 seconds; its last try records the status.
      return yield* new StepFailed({
        message: `archive_page_http_${httpStatus}`,
      });
    }
    yield* markStage(job, {
      reason,
      source,
      status: "failed",
      ...(httpStatus === undefined ? {} : { httpStatus }),
    });
    return { reason, status: "failed" } as ArchiveOutcome;
  }
  yield* cardWrites(job)
    .recordPageArchive({
      archive: {
        bytes: result.bytes,
        capturedAt: startedAt,
        kind: result.kind,
        source: result.source,
        sourceUrl: result.pageUrl,
        storageKey: result.storageKey,
      },
      cardId: job.cardId,
      durationMs: Date.now() - startedAt,
      ...(snapshotKey ? { snapshotKey } : {}),
    })
    .pipe(
      Effect.tapError((error) =>
        isSuperseded(error)
          ? // A newer run or a deleted card: nothing will ever point at this copy.
            job.deps
              .filesOp({ op: "delete-object", params: { key: destinationKey } })
              .pipe(Effect.ignore)
          : Effect.void
      )
    );
  return { kind: result.kind, status: "archived" } as ArchiveOutcome;
});
