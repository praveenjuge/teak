import type { PostHogBatch } from "@teak/api/posthog";
import type { ServerEventCatalog } from "@teak/shared/telemetry/analytics";
import { Clock, Context, Effect, Fiber } from "effect";
import { estimateWorkersAiCostUsd } from "../ai/aiPricing";
import { AiUsage } from "../ai/aiUsage";
import { errorMessage } from "../errors";
import { filesOpErrorCode, isTransientFilesOpCode } from "../protocol";
import {
  createWorkerBatch,
  reportBackgroundError,
  type TelemetryEnvVars,
  workerEventProperties,
} from "../telemetry/telemetry";
import { isSuperseded } from "./errors";
import { causeOf, StepNonRetryable } from "./step";

// PostHog events from workflow steps and queue consumers. One isolate runs
// many steps at once, so nothing here lives at module level: each step makes
// its own batch. In a workflow run the flush goes on beside the next step and
// the run waits for it at its end (`flushingBesideSteps`); anywhere else the
// batch is flushed before its work returns.

export const WORKERS_AI_PROVIDER = "cloudflare";

export interface WorkflowTelemetry {
  flush: Effect.Effect<void>;
  record: <Name extends "$ai_generation" | "card_processing_completed">(
    event: Name,
    properties: ServerEventCatalog[Name],
    distinctId: string | undefined
  ) => void;
}

export const createWorkflowTelemetry = (
  env: TelemetryEnvVars,
  options: { fetch?: typeof fetch } = {}
): WorkflowTelemetry => {
  const batch: PostHogBatch = createWorkerBatch(env, options);
  return {
    flush: Effect.ignoreCause(batch.flush),
    record: (event, properties, distinctId) => {
      batch.capture({
        distinctId,
        event,
        properties: workerEventProperties(properties),
      });
    },
  };
};

/** The flushes a workflow run has started and waits for at its end. */
const RunFlushes = Context.Reference<Fiber.Fiber<void>[] | undefined>(
  "teak/RunFlushes",
  { defaultValue: () => undefined }
);

/**
 * `run` without waiting for PostHog between its steps: each batch is sent as
 * its step ends, and the run waits for them all once its work is done.
 */
export const flushingBesideSteps = <A, E, R>(
  run: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const flushes: Fiber.Fiber<void>[] = [];
    return run.pipe(
      Effect.provideService(RunFlushes, flushes),
      Effect.ensuring(Effect.suspend(() => Fiber.awaitAll(flushes)))
    );
  });

const flushBatch = (telemetry: WorkflowTelemetry) =>
  Effect.flatMap(RunFlushes, (flushes) =>
    flushes
      ? Effect.map(Effect.forkDetach(telemetry.flush), (fiber) => {
          flushes.push(fiber);
        })
      : telemetry.flush
  );

/**
 * `use` with a telemetry batch of its own, flushed when it ends, however it
 * ends. A flush that fails is dropped: analytics never fail a step.
 */
export const withWorkflowTelemetry = <A, E, R>(
  env: TelemetryEnvVars,
  use: (telemetry: WorkflowTelemetry) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => createWorkflowTelemetry(env)),
    use,
    flushBatch
  );

interface TokenUsage {
  audioSeconds?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const usageOf = (value: unknown): TokenUsage | undefined =>
  value && typeof value === "object" && "usage" in value
    ? ((value as { usage?: TokenUsage }).usage ?? undefined)
    : undefined;

const failureUsage = (error: unknown): TokenUsage | undefined => {
  const cause = causeOf(error);
  return cause && typeof cause === "object" && "aiFacts" in cause
    ? usageOf((cause as { aiFacts?: unknown }).aiFacts)
    : undefined;
};

export const observeAiGeneration = <A, E, R>(
  telemetry: WorkflowTelemetry,
  input: { functionId: string; model: string; traceId?: string },
  generate: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const owner = (yield* AiUsage)?.userId;
    const record = (usage: TokenUsage | undefined, error?: unknown) =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        telemetry.record(
          "$ai_generation",
          {
            ...(error === undefined
              ? {}
              : { $ai_error: error instanceof Error ? error.name : "Error" }),
            $ai_input_tokens: usage?.inputTokens,
            $ai_is_error: error !== undefined,
            $ai_latency: (now - startedAt) / 1000,
            $ai_model: input.model,
            $ai_output_tokens: usage?.outputTokens,
            $ai_provider: WORKERS_AI_PROVIDER,
            $ai_span_name: input.functionId,
            $ai_total_cost_usd: estimateWorkersAiCostUsd({
              audioSeconds: usage?.audioSeconds,
              inputTokens: usage?.inputTokens,
              model: input.model,
              outputTokens: usage?.outputTokens,
            }),
            ...(input.traceId ? { $ai_trace_id: input.traceId } : {}),
          },
          owner
        )
      );
    return yield* generate.pipe(
      Effect.tap((result) => record(usageOf(result))),
      Effect.tapError((error) => record(failureUsage(error), causeOf(error)))
    );
  });

export const emitCardProcessingCompleted = (
  env: TelemetryEnvVars,
  properties: {
    aiLanguage?: string;
    cardType: string;
    durationMs: number;
    userId?: string;
  }
): Effect.Effect<void> =>
  withWorkflowTelemetry(env, (telemetry) =>
    Effect.sync(() =>
      telemetry.record(
        "card_processing_completed",
        {
          ...(properties.aiLanguage
            ? { ai_language: properties.aiLanguage }
            : {}),
          card_type: properties.cardType,
          duration_ms: properties.durationMs,
        },
        properties.userId
      )
    )
  );

export const isRetryableBackgroundError = (error: unknown): boolean => {
  const code = filesOpErrorCode(error);
  if (code) {
    return isTransientFilesOpCode(code);
  }
  return (
    isSuperseded(error) ||
    /retry|waiting|not yet|no (?:object|output) generated|failed to validate json|response did not match schema|rate.?limit|too many requests|tokens per (?:day|minute)|\b(?:tpd|tpm|429)\b/iu.test(
      errorMessage(error)
    )
  );
};

const isNonRetryable = (error: unknown): boolean =>
  error instanceof Error && error.name === "NonRetryableError";

/**
 * A step body that reports its failure once it is final (its last try, or
 * one that can't be retried), unless another run is expected to fix it.
 */
export const reportedStep =
  <T, E, R>(
    env: TelemetryEnvVars,
    context: {
      cardId?: string;
      maxAttempts: number;
      name: string;
      stage: string;
    },
    body: (ctx: { attempt: number }) => Effect.Effect<T, E, R>
  ) =>
  (ctx: { attempt: number }): Effect.Effect<T, E, R> =>
    body(ctx).pipe(
      Effect.tapError((failure) => {
        const error = causeOf(failure);
        const final =
          isNonRetryable(error) ||
          failure instanceof StepNonRetryable ||
          ctx.attempt >= context.maxAttempts;
        return final && !isRetryableBackgroundError(error)
          ? Effect.promise(() =>
              reportBackgroundError(env, undefined, error, {
                task: "card-processing",
                name: context.name,
                stage: context.stage,
                ...(context.cardId ? { "card.id": context.cardId } : {}),
              }).catch(() => undefined)
            )
          : Effect.void;
      })
    );
