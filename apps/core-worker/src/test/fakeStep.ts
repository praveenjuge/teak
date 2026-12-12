import type { WorkflowBackoff, WorkflowStepConfig } from "cloudflare:workers";
import { Cause, Effect } from "effect";
import { tryCall } from "../boundary/call";
import type { StepConfig, StepContext, Steps } from "../workflows/runtime";

const UNIT_MS: Record<string, number> = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
};
const DURATION = /^(\d+) (second|minute|hour)s?$/u;

/**
 * The wait Workflows applies after a failed attempt: the step's delay, or
 * what its delay function returned, scaled by `backoff` (exponential when
 * unset). Durations come back as they were given when nothing scales them.
 */
const withBackoff = (
  delay: unknown,
  backoff: WorkflowBackoff | undefined,
  attempt: number
): unknown => {
  const factor = {
    constant: 1,
    linear: attempt,
    exponential: 2 ** (attempt - 1),
  }[backoff ?? "exponential"];
  if (factor === 1) {
    return delay;
  }
  if (typeof delay === "number") {
    return delay * factor;
  }
  const match = typeof delay === "string" ? DURATION.exec(delay) : null;
  return match
    ? Number(match[1]) * (UNIT_MS[match[2] ?? ""] ?? 0) * factor
    : delay;
};

export interface StepRecord {
  attempts: number;
  name: string;
  outcome: "ok" | "error";
}

export const createFakeStep = (
  options: {
    failures?: Record<string, { error: Error; times: number }>;
    results?: Record<string, unknown>;
  } = {}
) => {
  const records: StepRecord[] = [];
  const sleeps: Array<{ duration: number | string; name: string }> = [];
  const delays: Array<{ attempt: number; delay: unknown; name: string }> = [];
  const failures = new Map(
    Object.entries(options.failures ?? {}).map(([name, failure]) => [
      name,
      { ...failure },
    ])
  );

  const run = <T>(
    name: string,
    config: StepConfig | undefined,
    callback: (ctx: StepContext) => Promise<T>
  ): Promise<T> =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (options.results && name in options.results) {
          records.push({ attempts: 0, name, outcome: "ok" });
          return options.results[name] as T;
        }
        const limit = config?.retries?.limit ?? 5;
        let attempt = 0;
        const execute = Effect.tryPromise(() => {
          attempt += 1;
          const failure = failures.get(name);
          if (failure && failure.times > 0) {
            failure.times -= 1;
            throw failure.error;
          }
          return callback({ attempt });
        });
        const result = yield* execute.pipe(
          Effect.retry({
            while: ({ cause: error }) =>
              Effect.gen(function* () {
                const nonRetryable =
                  error instanceof Error && error.name === "NonRetryableError";
                if (nonRetryable || attempt > limit) {
                  records.push({ attempts: attempt, name, outcome: "error" });
                  return false;
                }
                const delay = config?.retries?.delay;
                const base =
                  typeof delay === "function"
                    ? yield* tryCall({
                        try: () =>
                          delay({
                            ctx: {
                              attempt,
                              config: config as WorkflowStepConfig,
                              step: { count: 1, name },
                            },
                            error: error as Error,
                          }),
                        catch: (cause) => new Cause.UnknownError(cause),
                      })
                    : delay;
                delays.push({
                  attempt,
                  delay: withBackoff(base, config?.retries?.backoff, attempt),
                  name,
                });
                return true;
              }),
          }),
          Effect.catch((error) => Effect.die(error.cause))
        );
        records.push({ attempts: attempt, name, outcome: "ok" });
        return result;
      })
    );

  const step: Steps = {
    do: (<T>(
      name: string,
      configOrCallback: StepConfig | ((ctx: StepContext) => Promise<T>),
      maybeCallback?: (ctx: StepContext) => Promise<T>
    ) =>
      typeof configOrCallback === "function"
        ? run(name, undefined, configOrCallback)
        : run(name, configOrCallback, maybeCallback as never)) as Steps["do"],
    sleep: (name, duration) =>
      Effect.runPromise(
        Effect.sync(() => {
          sleeps.push({ duration, name });
        })
      ),
  };

  return {
    delays,
    names: () => records.map((record) => record.name),
    records,
    sleeps,
    step,
  };
};
