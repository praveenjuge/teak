import { describe, expect, it, TestClock } from "@teak/effect-test";
import { Clock, Data, Effect, Fiber } from "effect";
import { pollUntil } from "./release-cli.ts";

class Pending extends Data.TaggedError("Pending") {}
class Outage extends Data.TaggedError("Outage") {}

/**
 * An attempt that fails with `error` until its `succeedOn`th call; `calls`
 * holds the clock time of each call.
 */
const failing = <E>(error: () => E, succeedOn = Number.POSITIVE_INFINITY) => {
  const calls: number[] = [];
  const attempt = () =>
    Effect.gen(function* () {
      calls.push(yield* Clock.currentTimeMillis);
      return calls.length >= succeedOn
        ? calls.length
        : yield* Effect.fail(error());
    });
  return { attempt, calls };
};

/** Runs `poll` while the test clock moves an hour ahead. */
const run = <A, E>(poll: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(poll);
    yield* TestClock.adjust("1 hour");
    return yield* Fiber.await(fiber);
  });

describe("pollUntil", () => {
  it.effect("retries a pending failure until the attempt succeeds", () =>
    Effect.gen(function* () {
      const { attempt, calls } = failing(() => new Pending(), 3);
      const exit = yield* run(
        pollUntil(attempt, {
          interval: "10 millis",
          timeout: "1 second",
          retryOn: (error) => error._tag === "Pending",
        })
      );
      expect(exit).toMatchObject({ _tag: "Success", value: 3 });
      expect(calls).toEqual([0, 10, 20]);
    })
  );

  it.effect("fails with any other failure at once", () =>
    Effect.gen(function* () {
      const { attempt, calls } = failing((): Pending | Outage => new Outage());
      const exit = yield* run(
        pollUntil(attempt, {
          interval: "10 millis",
          timeout: "1 second",
          retryOn: (error) => error._tag === "Pending",
        })
      );
      expect(exit._tag).toBe("Failure");
      expect(calls).toEqual([0]);
    })
  );

  it.effect(
    "cuts the last pause at the deadline and makes one final attempt",
    () =>
      Effect.gen(function* () {
        const { attempt, calls } = failing(() => new Pending());
        const exit = yield* run(
          pollUntil(attempt, {
            interval: "40 millis",
            timeout: "100 millis",
            retryOn: () => true,
          })
        );
        expect(exit._tag).toBe("Failure");
        expect(calls).toEqual([0, 40, 80, 100]);
      })
  );

  it.effect("stops after the given number of attempts", () =>
    Effect.gen(function* () {
      const { attempt, calls } = failing(() => new Pending());
      const exit = yield* run(
        pollUntil(attempt, {
          attempts: 3,
          interval: "5 millis",
          timeout: "1 minute",
          retryOn: () => true,
        })
      );
      expect(exit._tag).toBe("Failure");
      expect(calls).toEqual([0, 5, 10]);
    })
  );
});
