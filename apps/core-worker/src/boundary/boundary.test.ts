import { describe, expect, test } from "bun:test";
import { Data, Effect } from "effect";
import type { BindingsEnv } from "../services";
import { createFakeBatch } from "../test/fakeQueue";
import { failureOf, runEntryPoint } from "./entry";
import { consumeMessages, QueueVerdict, settleMessages } from "./queue";

class Refused extends Data.TaggedError("Refused")<{ delay: number }> {}
class BindingFailed extends Data.TaggedError("BindingFailed")<{
  cause: unknown;
}> {}

describe("consumeMessages", () => {
  test("acks a success, asks about a failure, retries a defect", async () => {
    const { batch, settled } = createFakeBatch("teak-test", [
      "ok",
      "no",
      "boom",
    ]);
    await Effect.runPromise(
      consumeMessages(
        batch.messages,
        (message) => {
          if (message.body === "no") {
            return Effect.fail(new Refused({ delay: 30 }));
          }
          if (message.body === "boom") {
            return Effect.die(new Error("bug"));
          }
          return Effect.void;
        },
        {
          concurrency: 2,
          onFailure: ({ delay }) => Effect.succeed(QueueVerdict.retry(delay)),
        }
      )
    );
    expect(
      settled.map(({ outcome, retryDelaySeconds }) => [
        outcome,
        retryDelaySeconds,
      ])
    ).toEqual([
      ["ack", undefined],
      ["retry", 30],
      ["retry", undefined],
    ]);
  });

  test("runs at most `concurrency` messages at once", async () => {
    const { batch } = createFakeBatch("teak-test", [1, 2, 3, 4, 5, 6]);
    let running = 0;
    let most = 0;
    await Effect.runPromise(
      consumeMessages(
        batch.messages,
        () =>
          Effect.gen(function* () {
            running += 1;
            most = Math.max(most, running);
            yield* Effect.sleep(5);
            running -= 1;
          }),
        { concurrency: 3, onFailure: () => Effect.succeed(QueueVerdict.ack) }
      )
    );
    expect(most).toBe(3);
  });

  test("settles a group of messages by one Effect", async () => {
    const { batch, outcomes } = createFakeBatch("teak-test", [1, 2]);
    await Effect.runPromise(
      settleMessages(
        batch.messages,
        Effect.fail(new Refused({ delay: 0 })),
        () => Effect.succeed(QueueVerdict.ack)
      )
    );
    expect(outcomes()).toEqual(["ack", "ack"]);
  });
});

const invocation = {
  ctx: { waitUntil: () => undefined },
  env: {} as BindingsEnv,
};

describe("entry point boundary", () => {
  test("rejects with the error itself, not a wrapper", async () => {
    const thrown = new BindingFailed({ cause: new Error("d1 down") });
    await expect(runEntryPoint(invocation, Effect.fail(thrown))).rejects.toBe(
      thrown
    );
  });

  test("a defect rejects as it was thrown", async () => {
    await expect(
      runEntryPoint(invocation, Effect.die(new Error("bug")))
    ).rejects.toThrow("bug");
  });

  test("failureOf names what a binding threw", async () => {
    const thrown = new Error("d1 down");
    const exit = await Effect.runPromiseExit(
      Effect.fail(new BindingFailed({ cause: thrown }))
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(failureOf(exit.cause)).toBe(thrown);
    }
  });

  test("failureOf leaves a plain error as it is", async () => {
    const exit = await Effect.runPromiseExit(Effect.die(new Error("plain")));
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(failureOf(exit.cause)).toEqual(new Error("plain"));
    }
  });
});
