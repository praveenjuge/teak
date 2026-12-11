import { stageFailed } from "@teak/shared/processingStatus";
import { Effect } from "effect";
import { errorMessage } from "../../errors";
import { isSuperseded } from "../errors";
import { BACKEND_STEP, exponentialStep, stepAttempts } from "../runtime";
import type { EffectSteps } from "../step";
import { reportedStep, withWorkflowTelemetry } from "../telemetry";
import { type CardJob, cardWrites, loadCard } from "./context";
import { readLinkImageText } from "./linkText";
import { findPodcastEpisode, transcribeFoundEpisode } from "./podcast";
import { captureScreenshotStep, SCREENSHOT_STEP } from "./screenshot";

// The stages that follow a card's AI metadata, shared by card processing and
// the AI backfill queue, which runs them again once metadata it had to wait
// for has come. Step names are durable history: never rename one.

const PODCAST_STEP = exponentialStep(2, 60_000, "15 minutes");
const LINK_TEXT_STEP = exponentialStep(3, 30_000, "5 minutes");

/**
 * A step's failure that doesn't end the run: logged with `label`, then
 * `orElse`. A superseded run's failure passes through.
 */
export const unlessSuperseded =
  <B, E2, R2>(
    label: string,
    job: CardJob,
    orElse: Effect.Effect<B, E2, R2>,
    level: "error" | "warn" = "warn"
  ) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A | B, E | E2, R | R2> =>
    effect.pipe(
      Effect.catch(
        (error): Effect.Effect<B, E | E2, R2> =>
          isSuperseded(error)
            ? Effect.fail(error)
            : (level === "error" ? Effect.logError : Effect.logWarning)(label, {
                cardId: job.cardId,
                error: errorMessage(error),
              }).pipe(Effect.andThen(orElse))
      )
    );

/**
 * "capture screenshot" from the saved copy (so it keeps the page's styles),
 * then "read link image text" from the preview image or that screenshot.
 * Only a superseded run's failure escapes.
 */
export const linkScreenshotSteps = Effect.fn("cardProcessing.screenshotSteps")(
  function* (job: CardJob, steps: EffectSteps) {
    yield* steps
      .run(
        "capture screenshot",
        SCREENSHOT_STEP,
        reportedStep(
          job.env,
          {
            cardId: job.cardId,
            maxAttempts: stepAttempts(SCREENSHOT_STEP),
            name: "card.screenshot",
            stage: "screenshot",
          },
          (ctx) =>
            captureScreenshotStep(
              job,
              ctx.attempt,
              steps.once ? { lastAttempt: true } : {}
            )
        )
      )
      .pipe(
        Effect.asVoid,
        unlessSuperseded(
          "[cardProcessing] Screenshot failed",
          job,
          steps.run("mark screenshot failed", BACKEND_STEP, () =>
            Effect.gen(function* () {
              const loaded = yield* loadCard(job);
              const status = loaded?.card.processingStatus?.screenshot?.status;
              if (!loaded || status === "completed" || status === "failed") {
                return null;
              }
              yield* cardWrites(job).updateCardProcessing({
                cardId: job.cardId,
                processingStatus: {
                  screenshot: stageFailed(Date.now(), "screenshot_error"),
                },
              });
              return null;
            })
          ),
          "error"
        )
      );
    yield* steps
      .run("read link image text", LINK_TEXT_STEP, () => readLinkImageText(job))
      .pipe(
        unlessSuperseded(
          "[cardProcessing] Link image text failed",
          job,
          Effect.succeed(null)
        )
      );
  }
);

/**
 * "find podcast episode", then "transcribe podcast" when it found one. A miss
 * or a failure never fails the card; only a superseded run's failure escapes.
 */
export const podcastTranscriptSteps = Effect.fn(
  "cardProcessing.podcastTranscriptSteps"
)(function* (
  job: CardJob,
  steps: EffectSteps,
  options: { keepTranscript?: boolean } = {}
) {
  return yield* Effect.gen(function* () {
    const found = yield* steps.run("find podcast episode", PODCAST_STEP, () =>
      findPodcastEpisode(job, options)
    );
    const outcome =
      "audioUrl" in found
        ? yield* steps.run("transcribe podcast", PODCAST_STEP, () =>
            withWorkflowTelemetry(job.env, (telemetry) =>
              transcribeFoundEpisode(job, telemetry, found, options)
            )
          )
        : found;
    yield* Effect.logInfo("[cardProcessing] podcast transcript", {
      cardId: job.cardId,
      ...outcome,
    });
    return outcome;
  }).pipe(
    unlessSuperseded(
      "[cardProcessing] Podcast transcript failed",
      job,
      Effect.succeed(null)
    )
  );
});
