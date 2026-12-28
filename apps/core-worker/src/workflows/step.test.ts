import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { StepConfig, StepContext, Steps } from "./runtime";
import {
  effectSteps,
  onceEffectSteps,
  runInWorkflow,
  StepCallFailed,
  StepNonRetryable,
} from "./step";

const recordingSteps = () => {
  const calls: { config?: StepConfig; name: string }[] = [];
  const step = {
    do: (
      name: string,
      configOrCallback: unknown,
      maybeCallback?: (ctx: StepContext) => Promise<unknown>
    ) => {
      const callback =
        typeof configOrCallback === "function"
          ? (configOrCallback as (ctx: StepContext) => Promise<unknown>)
          : maybeCallback;
      calls.push({
        name,
        ...(typeof configOrCallback === "function"
          ? {}
          : { config: configOrCallback as StepConfig }),
      });
      return callback?.({ attempt: 1 });
    },
    sleep: () => Promise.resolve(undefined),
  } as unknown as Steps;
  return { calls, step };
};

describe("effectSteps", () => {
  it.live(
    "passes names and configs through and succeeds with the body's value",
    () =>
      Effect.gen(function* () {
        const { calls, step } = recordingSteps();
        const steps = effectSteps(step);
        const config: StepConfig = { retries: { delay: 1, limit: 2 } };
        expect(
          yield* Effect.promise(() =>
            runInWorkflow(
              {},
              steps.run("load card", config, (ctx) =>
                Effect.succeed(ctx.attempt)
              )
            )
          )
        ).toBe(1);
        expect(calls).toEqual([{ config, name: "load card" }]);
      })
  );

  it.live("a failed body throws what its call threw into the step", () =>
    Effect.gen(function* () {
      const { step } = recordingSteps();
      const error = new Error("Superseded: newer revision");
      const failed = yield* Effect.promise(() =>
        runInWorkflow(
          {},
          Effect.flip(
            effectSteps(step).run("x", {}, () =>
              Effect.fail(new StepCallFailed({ cause: error }))
            )
          )
        )
      );
      expect(failed).toBeInstanceOf(StepCallFailed);
      expect(failed.cause).toBe(error);
    })
  );

  it.live("StepNonRetryable reaches Workflows as NonRetryableError", () =>
    Effect.gen(function* () {
      const { step } = recordingSteps();
      const failed = yield* Effect.promise(() =>
        runInWorkflow(
          {},
          Effect.flip(
            effectSteps(step).run("x", {}, () =>
              Effect.fail(new StepNonRetryable({ message: "bad input" }))
            )
          )
        )
      );
      expect((failed.cause as Error).name).toBe("NonRetryableError");
      expect((failed.cause as Error).message).toContain("bad input");
    })
  );
});

describe("onceEffectSteps", () => {
  it.live(
    "runs the body once, outside Workflows, failing as its step would",
    () =>
      Effect.gen(function* () {
        const error = new Error("model down");
        const failed = yield* Effect.promise(() =>
          runInWorkflow(
            {},
            Effect.flip(
              onceEffectSteps.run("x", {}, () =>
                Effect.fail(new StepCallFailed({ cause: error }))
              )
            )
          )
        );
        expect(failed.cause).toBe(error);
      })
  );
});

describe("runInWorkflow", () => {
  it.live("turns StepNonRetryable into NonRetryableError", () =>
    Effect.gen(function* () {
      const rejected = yield* Effect.promise(() =>
        runInWorkflow(
          {},
          Effect.fail(new StepNonRetryable({ message: "bad input" }))
        ).catch((error: unknown) => error)
      );
      expect((rejected as Error).message).toContain("bad input");
      expect(rejected).not.toBeInstanceOf(StepNonRetryable);
    })
  );
});
