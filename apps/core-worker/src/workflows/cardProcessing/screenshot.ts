import {
  type ProcessingStageStatus,
  stageCompleted,
  stageFailed,
} from "@teak/shared/processingStatus";
import { Clock, Effect, Result } from "effect";
import { errorMessage } from "../../errors";
import { normalizeUrl } from "../../linkPreview/url";
import type {
  FilesCaptureScreenshotParams,
  FilesCaptureScreenshotResult,
} from "../../protocol";
import { decodeStepError, encodeStepError } from "../errors";
import { computedBackoff } from "../runtime";
import { causeOf, isNonRetryable } from "../step";
import {
  type CardJob,
  cardWrites,
  ensureObjectOwnership,
  type LoadedCard,
  objectKey,
} from "./context";
import { fetchLinkPageForCard } from "./linkMetadata";

export const SCREENSHOT_RETRYABLE_PREFIX = "workflow:screenshot:retryable:";

export interface ScreenshotRetryableError {
  message?: string;
  type: "http_error" | "renderer_unavailable";
}

export const SCREENSHOT_RETRY_POLICY: Record<
  ScreenshotRetryableError["type"],
  { delayMs: number; maxRetries: number }
> = {
  http_error: { delayMs: 5000, maxRetries: 1 },
  renderer_unavailable: { delayMs: 30_000, maxRetries: 3 },
};

const retryable = (info: ScreenshotRetryableError) =>
  Effect.fail(encodeStepError(SCREENSHOT_RETRYABLE_PREFIX, info));

export const parseScreenshotRetryableError = (
  error: unknown
): ScreenshotRetryableError | null =>
  decodeStepError(SCREENSHOT_RETRYABLE_PREFIX, causeOf(error));

export const SCREENSHOT_STEP = computedBackoff(
  ({ error }) =>
    SCREENSHOT_RETRY_POLICY[
      parseScreenshotRetryableError(error)?.type ?? "renderer_unavailable"
    ].delayMs,
  Math.max(
    ...Object.values(SCREENSHOT_RETRY_POLICY).map(
      ({ maxRetries }) => maxRetries
    )
  ),
  "5 minutes"
);

export type ScreenshotOutcome =
  | { status: "captured" | "skipped" }
  | { reason: string; status: "failed" };

const recordStage = (job: CardJob, screenshot: ProcessingStageStatus) =>
  cardWrites(job).updateCardProcessing({
    cardId: job.cardId,
    processingStatus: { screenshot },
  });

const render = (job: CardJob, params: FilesCaptureScreenshotParams) =>
  job.deps.filesOp({ op: "capture-screenshot", params }).pipe(
    Effect.catchIf(
      (error) => !isNonRetryable(error),
      (error) =>
        Effect.logWarning("[screenshot] Renderer unavailable", {
          cardId: job.cardId,
          error: errorMessage(error),
        }).pipe(
          Effect.andThen(
            retryable({
              message: errorMessage(error),
              type: "renderer_unavailable",
            })
          )
        )
    )
  );

const save = (
  job: CardJob,
  screenshotKey: string,
  { height, storedBytes, width }: FilesCaptureScreenshotResult
) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    cardWrites(job)
      .saveScreenshot({
        cardId: job.cardId,
        // How much the page shows: a near-blank page's JPEG is tiny, and its
        // tile uses the text layout instead (`isLowDetailScreenshot`).
        screenshotBytes: storedBytes,
        screenshotHeight: height,
        screenshotStorageKey: screenshotKey,
        screenshotUpdatedAt: now,
        screenshotWidth: width,
      })
      .pipe(Effect.as<ScreenshotOutcome>({ status: "captured" }))
  );

const screenshotTarget = Effect.fn(function* (
  job: CardJob,
  userId: string,
  loaded: LoadedCard | null
) {
  if (!loaded) {
    return null;
  }
  const key = objectKey(job, loaded, {
    cardId: job.cardId,
    role: "screenshot",
  });
  yield* ensureObjectOwnership(job, userId, key);
  return key;
});

const markAndRead = (job: CardJob) =>
  cardWrites(job).startScreenshot({ cardId: job.cardId });

type ScreenshotReads = Effect.Success<ReturnType<typeof markAndRead>>;

const capture = Effect.fn(function* (
  job: CardJob,
  attempt: number,
  { card, loaded }: ScreenshotReads
) {
  const done = (outcome: ScreenshotOutcome) => outcome;
  if (card?.type !== "link" || !card.url) {
    return done({ status: "skipped" });
  }
  const linkPreview = card.metadata?.linkPreview;
  if (linkPreview?.status !== "success") {
    return done({ status: "skipped" });
  }
  if (linkPreview.screenshotStorageKey && attempt === 1 && !job.refresh) {
    return done({ status: "skipped" });
  }

  // The saved copy carries the page's own styles, fonts and images; the
  // fetched page would render without them, since the renderer is offline.
  let screenshotKey: string | null = null;
  if (card.archiveKey) {
    screenshotKey = yield* screenshotTarget(job, job.origin.vault, loaded);
    if (!screenshotKey) {
      return done({ status: "skipped" });
    }
    const outcome = yield* render(job, {
      archiveKey: card.archiveKey,
      destinationKey: screenshotKey,
    });
    if (outcome.kind === "ok") {
      return yield* save(job, screenshotKey, outcome.data);
    }
    yield* Effect.logWarning(
      "[screenshot] Saved copy declined; capturing the page",
      { cardId: job.cardId, code: outcome.code }
    );
  }

  const page = yield* fetchLinkPageForCard(job, normalizeUrl(card.url)).pipe(
    Effect.catch((error) => {
      const message = errorMessage(error);
      return retryable({
        message,
        type: message.includes(":RENDERER_UNAVAILABLE:")
          ? "renderer_unavailable"
          : "http_error",
      });
    })
  );
  if (page.kind !== "ok") {
    return done({ reason: page.code.toLowerCase(), status: "failed" });
  }
  if (!page.data.fetched) {
    const { reason, status } = page.data;
    if (
      reason === "http_error" &&
      status &&
      (status >= 500 || status === 429)
    ) {
      return yield* retryable({
        message: `HTTP ${status}`,
        type: "http_error",
      });
    }
    if (reason === "fetch_failed") {
      return yield* retryable({ message: reason, type: "http_error" });
    }
    if (reason === "http_error") {
      return done({ reason: `http_${status ?? "error"}`, status: "failed" });
    }
    return done({
      reason: reason === "unsupported_type" ? "not_html" : reason,
      status: "failed",
    });
  }

  screenshotKey ??= yield* screenshotTarget(job, job.origin.vault, loaded);
  if (!screenshotKey) {
    return done({ status: "skipped" });
  }
  const outcome = yield* render(job, {
    destinationKey: screenshotKey,
    htmlGzipBase64: page.data.htmlGzipBase64,
  });
  if (outcome.kind === "declined") {
    return done({
      reason: `declined:${outcome.code.toLowerCase()}:${outcome.message}`.slice(
        0,
        200
      ),
      status: "failed",
    });
  }
  return yield* save(job, screenshotKey, outcome.data);
});

export const captureScreenshotStep = Effect.fn("cardProcessing.screenshot")(
  function* (
    job: CardJob,
    attempt: number,
    options: { lastAttempt?: boolean } = {}
  ) {
    const reads = yield* markAndRead(job);
    const captured = yield* Effect.result(capture(job, attempt, reads));
    if (Result.isFailure(captured)) {
      const error = captured.failure;
      const retry = parseScreenshotRetryableError(error);
      if (!retry) {
        if (!isNonRetryable(error)) {
          yield* recordStage(
            job,
            stageFailed(yield* Clock.currentTimeMillis, "screenshot_error")
          );
        }
        return yield* Effect.fail(error);
      }
      if (
        !options.lastAttempt &&
        attempt <= SCREENSHOT_RETRY_POLICY[retry.type].maxRetries
      ) {
        return yield* Effect.fail(error);
      }
      yield* Effect.logWarning("[screenshot] Failed", {
        cardId: job.cardId,
        type: retry.type,
      });
      yield* recordStage(
        job,
        stageFailed(yield* Clock.currentTimeMillis, retry.type)
      );
      return { reason: retry.type, status: "failed" } as ScreenshotOutcome;
    }
    const outcome = captured.success;
    if (outcome.status === "failed") {
      yield* recordStage(
        job,
        stageFailed(yield* Clock.currentTimeMillis, outcome.reason)
      );
    } else if (outcome.status === "skipped") {
      yield* recordStage(job, stageCompleted(yield* Clock.currentTimeMillis));
    }
    return outcome;
  }
);
