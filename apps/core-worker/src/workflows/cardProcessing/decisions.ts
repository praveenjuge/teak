import {
  CLEF_FLASH_MODEL_ID,
  CLEF_MODEL_ID,
  workflowOriginLabel,
} from "@teak/files-protocol";
import { currentAiUsageContext, runWithAiUsage } from "../../ai/aiUsage";
import { errorMessage } from "../../errors";
import { InvalidOpInput } from "../../opFailure";
import type { FilesOp, FilesOpParams } from "../../opSpecs";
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

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("decision_timed_out")),
      timeoutMs
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

export const runDecision = async <T, Op extends DecisionOp = DecisionOp>(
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
): Promise<T | null> => {
  if (!userId) {
    return null;
  }
  try {
    if ((await job.deps.aiGate(userId)) !== "allowed") {
      return null;
    }
    const decide = (batch: WorkflowTelemetry) =>
      observeAiGeneration(
        batch,
        {
          functionId: `teak.ai.decision.${op}`,
          model: DECISION_MODELS[op],
          traceId: job.cardId,
        },
        async () => {
          const outcome = await withTimeout(
            job.deps.filesOp({ op, params }),
            timeoutMs
          );
          if (outcome.kind === "declined") {
            return null;
          }
          const result = read(outcome.data);
          if (!result) {
            throw new InvalidOpInput("invalid_decision_reply");
          }
          return result;
        }
      );
    const metered = (batch: WorkflowTelemetry) =>
      currentAiUsageContext()
        ? decide(batch)
        : runWithAiUsage(
            {
              cardId: job.cardId,
              convexSiteUrl: workflowOriginLabel(job.origin),
              userId,
            },
            () => decide(batch)
          );
    return telemetry
      ? await metered(telemetry)
      : await withWorkflowTelemetry(job.env, metered);
  } catch (error) {
    console.warn("[cardProcessing/decisions] keeping the rules' answer", {
      cardId: job.cardId,
      message: errorMessage(error),
      op,
    });
    return null;
  }
};
