import { describe, expect, test } from "bun:test";
import { Data, Effect } from "effect";
import { createFakeBatch } from "../test/fakeQueue";
import { failureOf, reportingFailures, runEntryPoint } from "./entry";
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

describe("entry point boundary", () => {
  test("reports a failure once, as what the binding threw, and rejects with it", async () => {
    const thrown = new Error("d1 down");
    const reported: unknown[] = [];
    const run = runEntryPoint(
      Effect.fail(new BindingFailed({ cause: thrown })).pipe(
        reportingFailures((error) => {
          reported.push(error);
          return Promise.resolve();
        })
      )
    );
    await expect(run).rejects.toBeInstanceOf(BindingFailed);
    expect(reported).toEqual([thrown]);
  });

  test("a report that fails doesn't hide the entry point's error", async () => {
    const run = runEntryPoint(
      Effect.die(new Error("bug")).pipe(
        reportingFailures(() => Promise.reject(new Error("posthog down")))
      )
    );
    await expect(run).rejects.toThrow("bug");
  });

  test("failureOf leaves a plain error as it is", async () => {
    const exit = await Effect.runPromiseExit(Effect.die(new Error("plain")));
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(failureOf(exit.cause)).toEqual(new Error("plain"));
    }
  });
});
