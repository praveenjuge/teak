import {
  CLEF_FLASH_MODEL_ID,
  CLEF_MODEL_ID,
} from "@teak/shared/files/decisions";
import { Cause, Duration, Effect } from "effect";
import { AiUsage, withAiUsage } from "../../ai/aiUsage";
import { errorMessage } from "../../errors";
import { InvalidOpInput } from "../../ops/opFailure";
import type { FilesOp, FilesOpParams } from "../../ops/ops";
import { call, causeOf } from "../step";
import {
  observeAiGeneration,
  type WorkflowTelemetry,
  withWorkflowTelemetry,
} from "../telemetry";
import type { CardJob } from "./context";

export const CARD_PROCESSING_DECISION_TIMEOUT_MS = 3000;

export type DecisionOp = Extract<
  FilesOp,
  "decide-card-type" | "decide-link-category" | "decide-visual-styles"
>;

const DECISION_MODELS: Record<DecisionOp, string> = {
  "decide-card-type": CLEF_FLASH_MODEL_ID,
  "decide-link-category": CLEF_MODEL_ID,
  "decide-visual-styles": CLEF_FLASH_MODEL_ID,
};

/**
 * Asks Clef for `op`'s answer within `timeoutMs`. Null keeps the rules'
 * answer: no owner, AI paused for them, a decline, a timeout or any failure.
 */
export const runDecision = <T, Op extends DecisionOp = DecisionOp>(
  job: CardJob,
  {
    op,
    params,
    read,
    telemetry,
    timeoutMs = CARD_PROCESSING_DECISION_TIMEOUT_MS,
    userId,
  }: {
    op: Op;
    params: FilesOpParams<Op>;
    read: (data: unknown) => T | null;
    telemetry?: WorkflowTelemetry;
    timeoutMs?: number;
    userId: string | undefined;
  }
): Effect.Effect<T | null> => {
  if (!userId) {
    return Effect.succeed(null);
  }
  const decide = (batch: WorkflowTelemetry) =>
    observeAiGeneration(
      batch,
      {
        functionId: `teak.ai.decision.${op}`,
        model: DECISION_MODELS[op],
        traceId: job.cardId,
      },
      Effect.gen(function* () {
        const outcome = yield* job.deps
          .filesOp({ op, params })
          .pipe(Effect.timeout(Duration.millis(timeoutMs)));
        if (outcome.kind === "declined") {
          return null;
        }
        const result = read(outcome.data);
        if (!result) {
          return yield* Effect.fail(
            new InvalidOpInput("invalid_decision_reply")
          );
        }
        return result;
      })
    );
  return Effect.gen(function* () {
    if ((yield* call(() => job.deps.aiGate(userId))) !== "allowed") {
      return null;
    }
    const usage = yield* AiUsage;
    const metered = (batch: WorkflowTelemetry) =>
      usage
        ? decide(batch)
        : decide(batch).pipe(withAiUsage({ cardId: job.cardId, userId }));
    return yield* telemetry
      ? metered(telemetry)
      : withWorkflowTelemetry(job.env, metered);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "[cardProcessing/decisions] keeping the rules' answer",
        {
          cardId: job.cardId,
          message: errorMessage(causeOf(Cause.squash(cause))),
          op,
        }
      ).pipe(Effect.as(null))
    ),
    Effect.withSpan(`decision ${op}`)
  );
};
