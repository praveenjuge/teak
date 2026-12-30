import { ARTICLE_SUMMARY_MIN_WORDS } from "@teak/shared/text/article";
import {
  type CardProcessingParams,
  cardTypeStages,
} from "@teak/shared/files/cardProcessing";
import { Clock, Effect, Result } from "effect";
import type { Id } from "../../backend/documents/model";
import { errorMessage } from "../../errors";
import { isSuperseded, supersededReason } from "../errors";
import {
  BACKEND_STEP,
  computedBackoff,
  exponentialStep,
  NO_RETRY,
  runReported,
  stepAttempts,
  type WorkflowRun,
  workflowOrigin,
} from "../runtime";
import {
  causeOf,
  type EffectSteps,
  effectSteps,
  isNonRetryable,
  StepNonRetryable,
  type WorkflowServices,
} from "../step";
import {
  emitCardProcessingCompleted,
  flushingBesideSteps,
  reportedStep,
  withWorkflowTelemetry,
} from "../telemetry";
import { isAiProviderCapacityError } from "./aiMetadata";
import { ARCHIVE_STEP, archivePage, markArchiveFailed } from "./archive";
import {
  EXTRACT_ARTICLE_STEP,
  extractArticle,
  markArticleFailed,
  SUMMARIZE_ARTICLE_STEP,
  summarizeArticle,
} from "./article";
import { type CategorizationResult, categorizeLink } from "./categorization";
import { type CompletedClassification, classifyCard } from "./classification";
import {
  type CardJob,
  type CardProcessingDeps,
  cardWrites,
  createCardProcessingDeps,
  type HeldWrite,
  loadCard,
} from "./context";
import { resolveImageAnalysisKey } from "./imageAnalysisKey";
import {
  fetchLinkMetadata,
  type LinkMetadataResult,
  parseLinkMetadataRetryableError,
  readLinkFetch,
  retryLinkPreviewImage,
  saveFailedLinkPreview,
} from "./linkMetadata";
import { generateCardMetadata, type MetadataResult } from "./metadata";
import { isPodcastLink } from "./podcast";
import {
  extractPaletteFromImage,
  generateRenderables,
  type RenderablesResult,
} from "./renderables";
import {
  linkScreenshotSteps,
  podcastTranscriptSteps,
  unlessSuperseded,
} from "./tail";

// Step names are durable history: never rename one, and add new steps after
// the existing ones.

const LINK_METADATA_STEP = exponentialStep(5, 5000);
const CATEGORIZE_STEP = exponentialStep(5, 1200);
const RENDERABLES_STEP = exponentialStep(4, 5000);
// A busy image host (429 or 5xx) gets about 7½ minutes to come back.
const PREVIEW_IMAGE_STEP = exponentialStep(5, 30_000, "5 minutes");

const METADATA_ATTEMPTS = 8;
const METADATA_INITIAL_BACKOFF_MS = 400;
export const AI_CAPACITY_RETRIES = 10;

export const METADATA_STEP = computedBackoff(
  ({ ctx, error }) =>
    isAiProviderCapacityError(error)
      ? (`${ctx.attempt * 30} seconds` as const)
      : METADATA_INITIAL_BACKOFF_MS * 2 ** (ctx.attempt - 1),
  AI_CAPACITY_RETRIES,
  "15 minutes"
);

interface InitialFacts {
  classification: CompletedClassification | null;
  creationTime: number;
  hasArticle?: true;
  /** The image can be described now, before its size is read again. */
  imageReady?: true;
  linkCategory?: string;
  needsScreenshot?: true;
  rev: number;
  userId?: string;
}

export type CardProcessingResult =
  | {
      categorization?: { category: string; confidence: number };
      classification: { confidence: number; type: string };
      metadata: Pick<
        MetadataResult,
        | "aiLanguage"
        | "aiPromptVersion"
        | "aiTagsCount"
        | "hasSummary"
        | "hasTranscript"
        | "mode"
      >;
      mode: "completed";
      renderables?: { thumbnailGenerated: boolean };
    }
  | { mode: "archive_only"; archive: string; article: string }
  | { mode: "article_only"; article: string }
  | { mode: "skipped"; reason: "card_missing" | "superseded" };

export const cardJob = (
  { env, params }: Pick<WorkflowRun<CardProcessingParams>, "env" | "params">,
  overrides: Partial<CardProcessingDeps> = {}
): CardJob => ({
  cardId: params.cardId as Id<"cards">,
  deps: createCardProcessingDeps(env, workflowOrigin(params), overrides),
  env,
  origin: workflowOrigin(params),
  ...(params.refresh === true ? { refresh: true } : {}),
  rev: params.rev,
});

export const runCardProcessing = (
  run: WorkflowRun<CardProcessingParams>,
  overrides: Partial<CardProcessingDeps> = {}
): Effect.Effect<CardProcessingResult, unknown, WorkflowServices> => {
  const { params, step } = run;
  const job = cardJob(run, overrides);
  const processed = runReported(
    run,
    processCard(job, effectSteps(step), {
      archiveOnly: params.archiveOnly === true,
      articleOnly: params.archiveOnly !== true && params.articleOnly === true,
      metadataOnly: params.metadataOnly === true,
    }).pipe(
      Effect.catchIf(isSuperseded, (error) =>
        Effect.succeed<CardProcessingResult>({
          mode: "skipped",
          reason:
            supersededReason(error) === "card_missing"
              ? "card_missing"
              : "superseded",
        })
      )
    ),
    job.deps.backend
  );
  return flushingBesideSteps(processed);
};

const reported =
  (job: CardJob) =>
  <T, E, R>(
    name: string,
    stage: string,
    maxAttempts: number,
    body: (ctx: { attempt: number }) => Effect.Effect<T, E, R>
  ) =>
    reportedStep(
      job.env,
      { cardId: job.cardId, maxAttempts, name, stage },
      body
    );

export const processCard = Effect.fn("cardProcessing.run")(function* (
  job: CardJob,
  steps: EffectSteps,
  {
    archiveOnly,
    articleOnly,
    metadataOnly,
  }: {
    archiveOnly?: boolean;
    articleOnly?: boolean;
    metadataOnly?: boolean;
  }
) {
  const report = reported(job);
  const skipped = (
    reason: "card_missing" | "superseded"
  ): CardProcessingResult => ({ mode: "skipped", reason });
  const initial = yield* steps.run("load card", BACKEND_STEP, () =>
    loadCard(job).pipe(
      Effect.map((loaded): InitialFacts | null => {
        if (!loaded) {
          return null;
        }
        const { card } = loaded;
        const classify = card.processingStatus?.classify;
        return {
          classification:
            classify?.status === "completed"
              ? {
                  confidence: classify.confidence ?? 1,
                  mode: "completed",
                  type: card.type,
                }
              : null,
          creationTime: card.creationTime,
          ...(card.article?.status === "ready" ? { hasArticle: true } : {}),
          ...(card.type === "image" && resolveImageAnalysisKey(card)
            ? { imageReady: true }
            : {}),
          ...(card.metadata?.linkCategory?.category
            ? { linkCategory: card.metadata.linkCategory.category }
            : {}),
          ...(card.type === "link" &&
          card.processingStatus?.screenshot?.status !== "completed"
            ? { needsScreenshot: true }
            : {}),
          rev: card.processingRev ?? 0,
          userId: job.origin.vault,
        };
      })
    )
  );
  if (!initial) {
    return skipped("card_missing");
  }
  if (initial.rev !== job.rev) {
    return skipped("superseded");
  }

  if (archiveOnly) {
    const archive = yield* archivePageStep(job, steps);
    return {
      archive,
      article: yield* articleSteps(job, steps),
      mode: "archive_only",
    } satisfies CardProcessingResult;
  }
  if (articleOnly) {
    return {
      article: yield* articleSteps(job, steps),
      mode: "article_only",
    } satisfies CardProcessingResult;
  }

  const classified =
    initial.classification ??
    (yield* steps.run(
      "classify",
      BACKEND_STEP,
      report(
        "card.classification",
        "classification",
        stepAttempts(BACKEND_STEP),
        () => classifyCard(job)
      )
    ));
  if (classified.mode === "skipped") {
    return skipped("card_missing");
  }
  const cardType = classified.type;
  const stages = cardTypeStages(cardType);

  if (metadataOnly) {
    const metadata = yield* runMetadataStep(job, steps, cardType);
    if (
      isPodcastLink(cardType, initial.linkCategory) &&
      metadata.mode === "completed"
    ) {
      yield* podcastTranscriptSteps(job, steps, { keepTranscript: true });
    }
    if (initial.hasArticle && metadata.mode === "completed") {
      yield* summarizeArticleStep(job, steps);
    }
    if (initial.needsScreenshot && metadata.mode === "completed") {
      yield* linkScreenshotSteps(job, steps);
    }
    return completedResult(classified, cardType, metadata, null);
  }

  let held: HeldWrite[] = [];
  let previewImageDone = false;
  if (cardType === "link") {
    const fetched = yield* Effect.result(
      steps.run(
        "fetch link metadata",
        LINK_METADATA_STEP,
        report(
          "card.link_metadata",
          "link_metadata",
          stepAttempts(LINK_METADATA_STEP),
          () =>
            Effect.gen(function* () {
              const reads = yield* readLinkFetch(job);
              const card = reads.loaded?.card;
              if (!card?.url || card.metadataStatus !== "pending") {
                return { status: "skipped" } as LinkMetadataResult;
              }
              return yield* fetchLinkMetadata(job, reads, { hold: true });
            })
        )
      )
    );
    if (Result.isSuccess(fetched)) {
      held = fetched.success.held ?? [];
      previewImageDone = fetched.success.previewImageDone === true;
    } else {
      // A page still down, rate-limited or timing out once the retries are
      // spent gets a failed preview, as a 404 does, and the run goes on to
      // categorize and describe the link; a refresh keeps the stored preview.
      const error = fetched.failure;
      const failure = parseLinkMetadataRetryableError(error);
      if (!failure || isSuperseded(error)) {
        return yield* Effect.fail(error);
      }
      yield* steps.run(
        job.refresh
          ? "keep link preview after refresh"
          : "save failed link preview",
        BACKEND_STEP,
        () => saveFailedLinkPreview(job, failure)
      );
    }
  }

  let categorization: { category: string; confidence: number } | undefined;
  if (stages.categorize) {
    const categorized: CategorizationResult = yield* steps.run(
      "categorize",
      CATEGORIZE_STEP,
      report(
        "card.categorization",
        "categorization",
        stepAttempts(CATEGORIZE_STEP),
        () => categorizeLink(job, { held, hold: true })
      )
    );
    held = categorized.held ?? [];
    if (categorized.mode === "missing") {
      return skipped("card_missing");
    }
    categorization = {
      category: categorized.category,
      confidence: categorized.confidence,
    };
  }

  const runRenderables = steps
    .run(
      "generate renderables",
      RENDERABLES_STEP,
      report(
        "card.renderables",
        "renderables",
        stepAttempts(RENDERABLES_STEP),
        () => generateRenderables(job, cardType)
      )
    )
    .pipe(
      unlessSuperseded(
        "[cardProcessing] Renderables exhausted retries",
        job,
        steps
          .run("mark renderables failed", BACKEND_STEP, () =>
            cardWrites(job)
              .markCardRenderablesFailed({
                cardId: job.cardId,
                error: "thumbnail_generation_failed",
              })
              .pipe(Effect.as(null))
          )
          .pipe(
            Effect.as<RenderablesResult>({
              mode: "completed",
              success: false,
              thumbnailGenerated: false,
            })
          ),
        "error"
      )
    );

  const runMetadata = runMetadataStep(job, steps, cardType, { held });

  const paletteStep = steps
    .run("extract palette", NO_RETRY(), () =>
      extractPaletteFromImage(job).pipe(Effect.as(null))
    )
    .pipe(
      unlessSuperseded(
        "[cardProcessing] Palette extraction failed",
        job,
        Effect.succeed(null),
        "error"
      )
    );
  const renderablesSteps =
    cardType === "image"
      ? runRenderables.pipe(Effect.tap(() => paletteStep))
      : runRenderables;

  // Describing a video needs the thumbnail renderables makes, and an image
  // of unknown size the one they read. Anything else doesn't wait for them.
  const metadataNeedsRenderables =
    cardType === "video" || (cardType === "image" && !initial.imageReady);

  let metadata: MetadataResult;
  let renderables: RenderablesResult | null;
  if (metadataNeedsRenderables) {
    renderables = stages.renderables ? yield* renderablesSteps : null;
    metadata = yield* runMetadataStep(job, steps, cardType, {
      held,
      silentVideo: renderables?.silentVideo,
    });
  } else {
    // Both settle before either's failure ends the run: a run that reported
    // while the other step was still writing would leave that stage to the
    // failure handler, or its "mark failed" step to a run already over.
    const [metadataRun, renderablesRun] = yield* Effect.all(
      [
        Effect.result(runMetadata),
        Effect.result(
          stages.renderables ? renderablesSteps : Effect.succeed(null)
        ),
      ],
      { concurrency: "unbounded" }
    );
    if (Result.isFailure(metadataRun) && isSuperseded(metadataRun.failure)) {
      return yield* Effect.fail(metadataRun.failure);
    }
    if (
      Result.isFailure(renderablesRun) &&
      isSuperseded(renderablesRun.failure)
    ) {
      return yield* Effect.fail(renderablesRun.failure);
    }
    if (Result.isFailure(metadataRun)) {
      return yield* Effect.fail(metadataRun.failure);
    }
    if (Result.isFailure(renderablesRun)) {
      return yield* Effect.fail(renderablesRun.failure);
    }
    metadata = metadataRun.success;
    renderables = renderablesRun.success;
  }

  yield* steps
    .run("emit completion", NO_RETRY("1 minute"), () =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        emitCardProcessingCompleted(job.env, {
          ...(metadata.aiLanguage ? { aiLanguage: metadata.aiLanguage } : {}),
          cardType,
          durationMs: Math.max(0, now - initial.creationTime),
          ...(initial.userId ? { userId: initial.userId } : {}),
        })
      ).pipe(Effect.as(null))
    )
    .pipe(Effect.orElseSucceed(() => null));

  // A podcast episode's transcript comes after the card is complete: no
  // stage waits on it, and a miss or an error never fails the card.
  if (
    isPodcastLink(cardType, categorization?.category) &&
    metadata.mode === "completed"
  ) {
    yield* podcastTranscriptSteps(job, steps);
  }

  if (cardType === "link") {
    yield* archivePageStep(job, steps);
    if (metadata.mode === "completed") {
      yield* linkScreenshotSteps(job, steps);
    }
    yield* articleSteps(job, steps);
  }
  if (cardType === "link" && !previewImageDone) {
    yield* steps
      .run("store link preview image", PREVIEW_IMAGE_STEP, () =>
        retryLinkPreviewImage(job)
      )
      .pipe(
        unlessSuperseded(
          "[cardProcessing] Link preview image not stored",
          job,
          Effect.succeed(null)
        )
      );
  }

  return {
    ...completedResult(classified, cardType, metadata, renderables),
    ...(categorization ? { categorization } : {}),
  } satisfies CardProcessingResult;
});

const completedResult = (
  classified: { confidence: number },
  cardType: string,
  metadata: MetadataResult | null,
  renderables: RenderablesResult | null
): CardProcessingResult => ({
  classification: {
    confidence: classified.confidence,
    type: cardType,
  },
  metadata: {
    ...(metadata?.aiLanguage ? { aiLanguage: metadata.aiLanguage } : {}),
    ...(metadata?.aiPromptVersion
      ? { aiPromptVersion: metadata.aiPromptVersion }
      : {}),
    aiTagsCount: metadata?.aiTagsCount ?? 0,
    hasSummary: metadata?.hasSummary ?? false,
    hasTranscript: metadata?.hasTranscript ?? false,
    mode: metadata?.mode ?? "skipped",
  },
  mode: "completed",
  ...(renderables
    ? { renderables: { thumbnailGenerated: renderables.thumbnailGenerated } }
    : {}),
});

/**
 * "archive page", and "mark archive failed" once its retries are spent; only
 * a superseded run's failure escapes. Says what happened, for the run's result.
 */
const archivePageStep = (job: CardJob, steps: EffectSteps) =>
  steps
    .run("archive page", ARCHIVE_STEP, (ctx) => archivePage(job, ctx.attempt))
    .pipe(
      Effect.map((outcome) =>
        outcome.status === "archived"
          ? outcome.kind
          : `${outcome.status}:${outcome.reason}`
      ),
      unlessSuperseded(
        "[cardProcessing] Page archive failed",
        job,
        steps
          .run("mark archive failed", BACKEND_STEP, () =>
            markArchiveFailed(job)
          )
          .pipe(
            Effect.catch((markError) =>
              isSuperseded(markError) ? Effect.fail(markError) : Effect.void
            ),
            Effect.as("failed:unreachable")
          )
      )
    );

/**
 * "extract article", then "summarize article" when it made one. A failure
 * fails only the article stage ("mark article failed"); a summary that can't
 * be written leaves the one the card has. Only a superseded run's failure
 * escapes. Says what happened, for the run's result.
 */
const articleSteps = (job: CardJob, steps: EffectSteps) =>
  steps
    .run("extract article", EXTRACT_ARTICLE_STEP, () => extractArticle(job))
    .pipe(
      Effect.flatMap((extracted) => {
        if (extracted.status !== "extracted") {
          return Effect.succeed(
            "reason" in extracted
              ? `${extracted.status}:${extracted.reason}`
              : extracted.status
          );
        }
        return extracted.wordCount >= ARTICLE_SUMMARY_MIN_WORDS
          ? summarizeArticleStep(job, steps).pipe(Effect.as("article"))
          : Effect.succeed("article");
      }),
      unlessSuperseded(
        "[cardProcessing] Article extraction failed",
        job,
        steps
          .run("mark article failed", BACKEND_STEP, () =>
            markArticleFailed(job)
          )
          .pipe(
            Effect.catch((markError) =>
              isSuperseded(markError) ? Effect.fail(markError) : Effect.void
            ),
            Effect.as("failed:extract_error")
          )
      )
    );

const summarizeArticleStep = (job: CardJob, steps: EffectSteps) =>
  steps
    .run("summarize article", SUMMARIZE_ARTICLE_STEP, () =>
      withWorkflowTelemetry(job.env, (telemetry) =>
        summarizeArticle(job, telemetry)
      )
    )
    .pipe(
      unlessSuperseded(
        "[cardProcessing] Article summary failed",
        job,
        Effect.succeed(null)
      )
    );

/**
 * "generate metadata": AI capacity retries for up to 10 tries; anything else
 * gets `METADATA_ATTEMPTS`, and its last one ends the step.
 */
const runMetadataStep = (
  job: CardJob,
  steps: EffectSteps,
  cardType: string,
  {
    held = [],
    silentVideo,
  }: { held?: readonly HeldWrite[]; silentVideo?: boolean } = {}
) =>
  steps.run(
    "generate metadata",
    METADATA_STEP,
    reported(job)(
      "card.ai_metadata",
      "ai_metadata",
      AI_CAPACITY_RETRIES + 1,
      (ctx) =>
        withWorkflowTelemetry(job.env, (telemetry) =>
          generateCardMetadata(job, telemetry, cardType, {
            capacity: ctx.attempt > AI_CAPACITY_RETRIES ? "defer" : "retry",
            held,
            lastAttempt: ctx.attempt >= METADATA_ATTEMPTS,
            markInProgress: true,
            restorePendingOnDefer: true,
            silentVideo,
          })
        ).pipe(
          Effect.mapError((error) =>
            !isAiProviderCapacityError(error) &&
            ctx.attempt >= METADATA_ATTEMPTS &&
            !isNonRetryable(error)
              ? new StepNonRetryable({ message: errorMessage(causeOf(error)) })
              : error
          )
        )
    )
  );
