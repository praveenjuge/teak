import { describe, expect, test } from "bun:test";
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
    sleep: async () => undefined,
  } as unknown as Steps;
  return { calls, step };
};

describe("effectSteps", () => {
  test("passes names and configs through and succeeds with the body's value", async () => {
    const { calls, step } = recordingSteps();
    const steps = effectSteps(step);
    const config: StepConfig = { retries: { delay: 1, limit: 2 } };
    expect(
      await runInWorkflow(
        {},
        steps.run("load card", config, (ctx) => Effect.succeed(ctx.attempt))
      )
    ).toBe(1);
    expect(calls).toEqual([{ config, name: "load card" }]);
  });

  // Only the message crosses a step: Workflows records what the body threw.
  test("a failed body throws what its call threw into the step", async () => {
    const { step } = recordingSteps();
    const error = new Error("Superseded: newer revision");
    const failed = await runInWorkflow(
      {},
      Effect.flip(
        effectSteps(step).run("x", {}, () =>
          Effect.fail(new StepCallFailed({ cause: error }))
        )
      )
    );
    expect(failed).toBeInstanceOf(StepCallFailed);
    expect(failed.cause).toBe(error);
  });

  test("StepNonRetryable reaches Workflows as NonRetryableError", async () => {
    const { step } = recordingSteps();
    const failed = await runInWorkflow(
      {},
      Effect.flip(
        effectSteps(step).run("x", {}, () =>
          Effect.fail(new StepNonRetryable({ message: "bad input" }))
        )
      )
    );
    expect((failed.cause as Error).name).toBe("NonRetryableError");
    expect((failed.cause as Error).message).toContain("bad input");
  });
});

describe("onceEffectSteps", () => {
  test("runs the body once, outside Workflows, failing as its step would", async () => {
    const error = new Error("model down");
    const failed = await runInWorkflow(
      {},
      Effect.flip(
        onceEffectSteps.run("x", {}, () =>
          Effect.fail(new StepCallFailed({ cause: error }))
        )
      )
    );
    expect(failed.cause).toBe(error);
  });
});

describe("runInWorkflow", () => {
  test("turns StepNonRetryable into NonRetryableError", async () => {
    const rejected = await runInWorkflow(
      {},
      Effect.fail(new StepNonRetryable({ message: "bad input" }))
    ).catch((error: unknown) => error);
    expect((rejected as Error).message).toContain("bad input");
    expect(rejected).not.toBeInstanceOf(StepNonRetryable);
  });
});
