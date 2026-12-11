import { Context, Data, Effect, Layer } from "effect";
import { errorMessage } from "../errors";
import { OpFailure } from "../opFailure";
import type { FilesAiGenerationFacts } from "../protocol";
import { runObserved } from "../services/observability";
import {
  type AiGatewayEnv,
  aiRunOptions,
  type WorkersAiBinding,
} from "./aiGateway";
import { type AiUsageContext, currentAiUsageContext } from "./aiUsage";

/**
 * How often the AI Gateway tries a failed call again inside the op, before
 * the op answers AI_CAPACITY and the caller's own retries (a workflow
 * step's, a queue's) take over.
 */
export const WORKERS_AI_CAPACITY_RETRIES = 2;

const CAPACITY_MESSAGE =
  /\b(?:rate limit(?:ed| reached)?|too many requests|tokens per (?:day|minute)|tpd|tpm|429|3040)\b|capacity temporarily exceeded/iu;

const numericErrorFact = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return Number(value);
  }
  return undefined;
};

/** Workers AI turned the call away because it, or the account, is busy. */
export const isCapacityError = (error: unknown): boolean => {
  const message = errorMessage(error);
  if (error && typeof error === "object") {
    const facts = error as {
      status?: unknown;
      statusCode?: unknown;
      code?: unknown;
    };
    const status = numericErrorFact(facts.status ?? facts.statusCode);
    const code = numericErrorFact(facts.code);
    if (status === 429 || code === 3040 || code === 3036) {
      return true;
    }
    if (code !== undefined) {
      return false;
    }
    if (/\b(?:3040|3036)\b/u.test(message)) {
      return true;
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return false;
    }
  }
  return CAPACITY_MESSAGE.test(message);
};

const PROVIDER_FAILURE_CODES = new Set([5007, 5028]);

/**
 * Workers AI itself failed: a 5xx, an internal error (5007) or a retired
 * model (5028, as on 2026-11-20). Another try later may work, or a fixed
 * deploy will, so callers wait the way they do for capacity instead of
 * failing the card.
 */
export const isProviderFailure = (error: unknown): boolean => {
  if (!error || typeof error !== "object") {
    return false;
  }
  const facts = error as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
  };
  const status = numericErrorFact(facts.status ?? facts.statusCode);
  const code =
    numericErrorFact(facts.code) ??
    numericErrorFact(/^(\d{4}):/u.exec(errorMessage(error))?.[1]);
  return (
    (code !== undefined && PROVIDER_FAILURE_CODES.has(code)) ||
    (status !== undefined && status >= 500 && status < 600)
  );
};

/** The op failure a call still at capacity after its retries ends with. */
export const aiCapacityFailure = (
  aiFacts: FilesAiGenerationFacts = { validationRetryCount: 0 }
): OpFailure =>
  new OpFailure("ai_capacity", {
    aiFacts,
    message: "workers_ai_capacity_exhausted",
  });

export interface WorkersAiEnv extends AiGatewayEnv {
  AI?: WorkersAiBinding;
}

/** Workers AI, or the account, is too busy for the call right now. */
export class WorkersAiBusy extends Data.TaggedError("WorkersAiBusy")<{
  cause: unknown;
}> {}

/** Workers AI itself failed the call (see `isProviderFailure`). */
export class WorkersAiBroken extends Data.TaggedError("WorkersAiBroken")<{
  cause: unknown;
}> {}

/** Workers AI refused the call for any other reason, such as bad input. */
export class WorkersAiRejected extends Data.TaggedError("WorkersAiRejected")<{
  cause: unknown;
}> {}

/** The Worker has no AI binding. */
export class WorkersAiMissing extends Data.TaggedError("WorkersAiMissing") {}

export type WorkersAiError =
  | WorkersAiBroken
  | WorkersAiBusy
  | WorkersAiMissing
  | WorkersAiRejected;

export interface WorkersAiCall {
  aiFacts?: FilesAiGenerationFacts;
  capacityRetries?: number;
  functionId: string;
  input: Record<string, unknown>;
  model: string;
  /**
   * Whose call it is, for the AI Gateway's usage metadata. Left out, it's
   * read from `runWithAiUsage` where `workersAi` is called; code that runs
   * the call later, on an Effect fiber, captures it first.
   */
  usage?: AiUsageContext;
}

const classify = (cause: unknown): WorkersAiError => {
  if (isCapacityError(cause)) {
    return new WorkersAiBusy({ cause });
  }
  return isProviderFailure(cause)
    ? new WorkersAiBroken({ cause })
    : new WorkersAiRejected({ cause });
};

/**
 * One Workers AI call through the AI Gateway when one is set, which counts
 * its tokens and cost and tries a failed call again with backoff
 * (`aiRunOptions`, `capacityRetries` more tries), failing with why it failed.
 */
export const workersAi = (
  env: WorkersAiEnv,
  call: WorkersAiCall
): Effect.Effect<unknown, WorkersAiError> => {
  const ai = env.AI;
  if (!ai) {
    return Effect.fail(new WorkersAiMissing());
  }
  // Read now, in the caller's context, not later on the Effect's fiber.
  const usage = call.usage ?? currentAiUsageContext();
  const options = aiRunOptions(
    env,
    call.capacityRetries ?? WORKERS_AI_CAPACITY_RETRIES,
    {
      functionId: call.functionId,
      ...(usage?.userId ? { userId: usage.userId } : {}),
      ...(usage?.cardId ? { cardId: usage.cardId } : {}),
    }
  );
  return Effect.tryPromise({
    // Like `await ai.run()`: a binding that answers without a Promise counts.
    try: () =>
      Promise.resolve().then(() => ai.run(call.model, call.input, options)),
    catch: classify,
  }).pipe(
    Effect.withSpan("WorkersAi.run", {
      attributes: {
        "ai.function_id": call.functionId,
        "ai.model": call.model,
        ...(usage?.cardId ? { "teak.card_id": usage.cardId } : {}),
      },
    })
  );
};

export interface WorkersAiShape {
  /** One Workers AI call through the AI Gateway (`workersAi`). */
  readonly run: (call: WorkersAiCall) => Effect.Effect<unknown, WorkersAiError>;
}

/**
 * Workers AI, `AI`, as an Effect service, with the AI Gateway settings from
 * the same `env`. A missing `AI` fails each call with `WorkersAiMissing`.
 */
export class WorkersAi extends Context.Service<WorkersAi, WorkersAiShape>()(
  "teak/WorkersAi"
) {
  static readonly make = (env: WorkersAiEnv): WorkersAiShape => ({
    run: (call) => Effect.suspend(() => workersAi(env, call)),
  });

  /** Built per request, from that request's `env`. */
  static readonly layer = (env: WorkersAiEnv) =>
    Layer.succeed(WorkersAi, WorkersAi.make(env));
}

/**
 * The thrown form of a `workersAi` failure that op code answers with. Busy or
 * broken is the `ai_capacity` op failure (AI_CAPACITY), carrying `aiFacts`
 * when the caller has them, so the caller's step backs off and then defers
 * instead of losing the card; any other error comes back as Workers AI threw
 * it.
 */
export const workersAiThrown = (
  error: WorkersAiError,
  aiFacts?: FilesAiGenerationFacts
): unknown => {
  switch (error._tag) {
    case "WorkersAiBusy":
    case "WorkersAiBroken":
      return aiCapacityFailure(aiFacts);
    case "WorkersAiMissing":
      return new Error("workers_ai_not_configured");
    default:
      return error.cause;
  }
};

/**
 * Every Workers AI call an op makes, as a Promise: `workersAi`, with its
 * failure thrown as `workersAiThrown` says.
 *
 * `capacityRetries: 0` leaves the waiting to the caller: card metadata's
 * workflow step backs off for half a minute and more on AI_CAPACITY, and
 * embeddings answer the backend inside its timeout.
 */
export const runWorkersAi = (
  env: WorkersAiEnv,
  call: WorkersAiCall
): Promise<unknown> => {
  // Read now, in the caller's `runWithAiUsage`, before the fiber runs.
  const usage = call.usage ?? currentAiUsageContext();
  return runObserved(
    WorkersAi.use((ai) => ai.run(usage ? { ...call, usage } : call)).pipe(
      Effect.mapError((error) => workersAiThrown(error, call.aiFacts)),
      Effect.provide(WorkersAi.layer(env))
    )
  );
};
