import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { StepConfig, StepContext, Steps } from "./runtime";
import { observedSteps, runInWorkflow, StepNonRetryable } from "./step";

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

describe("observedSteps", () => {
  test("passes names and configs through and resolves with the body's value", async () => {
    const { calls, step } = recordingSteps();
    const steps = observedSteps(step, {});
    const config: StepConfig = { retries: { delay: 1, limit: 2 } };
    expect(await steps.do("load card", config, async () => 42)).toBe(42);
    expect(await steps.do("plain", async () => "ok")).toBe("ok");
    expect(calls).toEqual([{ config, name: "load card" }, { name: "plain" }]);
  });

  test("rejects with the error the body threw", async () => {
    const { step } = recordingSteps();
    const error = new Error("Superseded: newer revision");
    await expect(
      observedSteps(step, {}).do("x", () => Promise.reject(error))
    ).rejects.toBe(error);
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
