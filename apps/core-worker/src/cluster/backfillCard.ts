import type { Id } from "@teak/api/appApi/model";
import { Effect } from "effect";
import type { WorkflowOriginParams } from "../protocol";
import {
  type CardJob,
  type CardProcessingDeps,
  createCardProcessingDeps,
} from "../workflows/cardProcessing/context";
import { generateCardMetadata } from "../workflows/cardProcessing/metadata";
import {
  linkScreenshotSteps,
  podcastTranscriptSteps,
} from "../workflows/cardProcessing/tail";
import { type BackgroundEnv, workflowOrigin } from "../workflows/runtime";
import { onceEffectSteps } from "../workflows/step";
import { withWorkflowTelemetry } from "../workflows/telemetry";

/** A card the vault claimed for its AI backfill, at its claimed revision. */
export type BackfillCard = {
  cardId: string;
  rev: number;
} & WorkflowOriginParams;

/** Runs a claimed card's AI steps: one `AiBackfillLane` attempt. */
export const backfillCard = Effect.fn("aiBackfill.card")(function* (
  env: BackgroundEnv,
  message: BackfillCard,
  overrides: Partial<CardProcessingDeps>
) {
  const job: CardJob = {
    cardId: message.cardId as Id<"cards">,
    deps: createCardProcessingDeps(env, workflowOrigin(message), overrides),
    env,
    origin: workflowOrigin(message),
    rev: message.rev,
  };
  const result = yield* withWorkflowTelemetry(env, (telemetry) =>
    generateCardMetadata(job, telemetry, undefined, {
      capacity: "retry",
      restorePendingOnDefer: false,
    })
  );
  if (result.mode === "completed" && result.cardType === "link") {
    // A podcast episode, which card processing left untranscribed while its
    // AI metadata waited, then the screenshot and the text in its images.
    yield* podcastTranscriptSteps(job, onceEffectSteps, {
      keepTranscript: true,
    });
    yield* linkScreenshotSteps(job, onceEffectSteps);
  }
});
