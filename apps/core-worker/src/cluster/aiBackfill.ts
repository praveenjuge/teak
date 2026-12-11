import { Context, Effect, Layer, Schema } from "effect";
import { Entity } from "effect/cluster";
import { Rpc } from "effect/rpc";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { errorMessage } from "../errors";
import { isVaultName } from "../protocol";
import { runMessage } from "../queues/aiBackfill";
import { reportBackgroundError } from "../telemetry";
import { isAiProviderCapacityError } from "../workflows/cardProcessing/aiMetadata";
import { isSuperseded } from "../workflows/errors";
import type { BackgroundEnv } from "../workflows/runtime";
import { causeOf, isNonRetryable } from "../workflows/step";

// The AI backfill on effect/workflow: a card whose AI output never came is
// one durable `AiBackfill` run, which hands the card to one of two
// `AiBackfillLane` entities and, while Workers AI is busy, sleeps on a
// durable clock before trying again. Each lane takes one card at a time, so
// at most two cards use Workers AI's capacity at once, as the queue it
// replaces allowed.

/** The Worker's env, for the cluster's handlers (src/cluster/index.ts provides it). */
export class ClusterWorkerEnv extends Context.Service<
  ClusterWorkerEnv,
  BackgroundEnv
>()("teak/cluster/ClusterWorkerEnv") {}

const CardRef = {
  cardId: Schema.NonEmptyString,
  rev: Schema.Int,
  vault: Schema.String.pipe(Schema.refine(isVaultName)),
};

/** How one lane attempt ended. */
const LaneOutcome = Schema.Union([
  /** Its AI steps ran. */
  Schema.Struct({ _tag: Schema.tag("Done") }),
  /** Newer work replaced it, or it can never succeed. */
  Schema.Struct({ _tag: Schema.tag("Dropped") }),
  /** Workers AI was busy. */
  Schema.Struct({ _tag: Schema.tag("Busy") }),
  Schema.Struct({ _tag: Schema.tag("Failed"), message: Schema.String }),
]);
type LaneOutcome = typeof LaneOutcome.Type;

export const AiBackfillLane = Entity.make("AiBackfillLane", [
  Rpc.make("Backfill", { payload: CardRef, success: LaneOutcome }),
]);

/** The lanes cards are spread over: Workers AI calls at once, at most. */
export const AI_BACKFILL_LANES = 2;

/** A card's lane, the same every time. */
export const laneOf = (cardId: string): string => {
  let hash = 0;
  for (const char of cardId) {
    hash = (hash * 31 + char.charCodeAt(0)) % 2_147_483_647;
  }
  return String(hash % AI_BACKFILL_LANES);
};

const outcomeOf = (failure: unknown): LaneOutcome => {
  if (isSuperseded(failure) || isNonRetryable(failure)) {
    return { _tag: "Dropped" };
  }
  if (isAiProviderCapacityError(failure)) {
    return { _tag: "Busy" };
  }
  return { _tag: "Failed", message: errorMessage(causeOf(failure)) };
};

export const AiBackfillLaneLive = AiBackfillLane.toLayer(
  Effect.gen(function* () {
    const env = yield* ClusterWorkerEnv;
    return AiBackfillLane.of({
      Backfill: ({ payload }) =>
        runMessage(env, payload, {}).pipe(
          Effect.as<LaneOutcome>({ _tag: "Done" }),
          Effect.catchCause((cause) =>
            Effect.succeed(outcomeOf(causeOf(cause)))
          ),
          Effect.annotateLogs({ "card.id": payload.cardId })
        ),
    });
  }),
  // One card at a time per lane.
  { concurrency: 1 }
);

/** Lane attempts before a card is reported; the queue allowed as many deliveries. */
export const MAX_ATTEMPTS = 11;

export const AiBackfillWorkflow = Workflow.make("AiBackfill", {
  payload: { ...CardRef, attempt: Schema.Int },
  // A claim is one run: the vault claims a card again, with its next
  // attempt number, if this one leaves it without AI output.
  idempotencyKey: ({ attempt, cardId, rev, vault }) =>
    `${vault}/${cardId}/${rev}/${attempt}`,
});

export const AiBackfillWorkflowLive = AiBackfillWorkflow.toLayer(
  Effect.fn("aiBackfill.workflow")(function* (payload) {
    const env = yield* ClusterWorkerEnv;
    const lanes = yield* AiBackfillLane.client;
    const card = {
      cardId: payload.cardId,
      rev: payload.rev,
      vault: payload.vault,
    };
    let last: LaneOutcome = { _tag: "Failed", message: "not run" };
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      last = yield* Activity.make({
        name: `lane-${attempt}`,
        success: LaneOutcome,
        execute: lanes(laneOf(card.cardId))
          .Backfill(card)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.succeed<LaneOutcome>({
                _tag: "Failed",
                message: errorMessage(causeOf(cause)),
              })
            )
          ),
      });
      if (last._tag === "Done" || last._tag === "Dropped") {
        return;
      }
      // Busy waits longer each time, as the queue's retries did.
      yield* DurableClock.sleep({
        name: `wait-${attempt}`,
        duration: `${last._tag === "Busy" ? 60 * attempt : 60} seconds`,
      });
    }
    yield* Effect.promise(() =>
      reportBackgroundError(
        env,
        undefined,
        new Error(last._tag === "Failed" ? last.message : "ai_backfill_busy"),
        { "card.id": card.cardId, task: "ai-backfill" }
      ).catch(() => undefined)
    );
  })
);

/** The AI backfill's entity and workflow, for the cluster's layer. */
export const aiBackfillLayer = Layer.mergeAll(
  AiBackfillLaneLive,
  AiBackfillWorkflowLive
);
