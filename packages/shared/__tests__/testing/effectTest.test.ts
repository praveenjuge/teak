import {
  Console,
  Context,
  Data,
  Effect,
  Fiber,
  Layer,
  Ref,
  Schedule,
} from "effect";
import {
  describe,
  expect,
  flakyTest,
  it,
  layer,
  runTest,
  TestClock,
  TestConsole,
} from "../../testing/effectTest";

class Counter extends Context.Service<
  Counter,
  { readonly next: Effect.Effect<number> }
>()("@teak/shared/testing/effectTest/Counter") {
  static readonly builds = { count: 0 };
  static readonly releases = { count: 0 };
  static readonly layer = Layer.effect(
    Counter,
    Effect.gen(function* () {
      Counter.builds.count += 1;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Counter.releases.count += 1;
        })
      );
      const ref = yield* Ref.make(0);
      return Counter.of({ next: Ref.updateAndGet(ref, (n) => n + 1) });
    })
  );
}

class Typed extends Data.TaggedError("Typed")<{ message: string }> {}

describe("it.effect", () => {
  it.effect("runs an Effect as a test", () =>
    Effect.gen(function* () {
      expect(yield* Effect.succeed(2)).toBe(2);
    })
  );

  it.effect("moves time only when the test moves it", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.sleep("1 hour").pipe(Effect.as("woke"))
      );
      yield* TestClock.adjust("59 minutes");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 minute");
      expect(yield* Fiber.join(fiber)).toBe("woke");
    })
  );

  it.effect("runs retry schedules on virtual time", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        Ref.updateAndGet(attempts, (n) => n + 1).pipe(
          Effect.flatMap((n) =>
            n < 3 ? Effect.fail("again") : Effect.succeed(n)
          ),
          Effect.retry(Schedule.spaced("10 seconds"))
        )
      );
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(fiber)).toBe(3);
    })
  );

  it.effect("captures console output", () =>
    Effect.gen(function* () {
      yield* Console.log("captured");
      expect(yield* TestConsole.logLines).toEqual(["captured"]);
    })
  );

  it.effect("closes the test's scope", () =>
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.void);
    })
  );

  it.effect.each([1, 2, 3])("each case %#", (n) =>
    Effect.sync(() => expect(n).toBeGreaterThan(0))
  );

  it.effect.skipIf(true)("skipIf skips", () => Effect.die("never runs"));
});

describe("it.live", () => {
  it.live("uses the real clock", () =>
    Effect.gen(function* () {
      const before = Date.now();
      yield* Effect.sleep("5 millis");
      expect(Date.now()).toBeGreaterThanOrEqual(before + 4);
    })
  );
});

describe("runTest", () => {
  it.live("rejects with the typed failure", () =>
    Effect.promise(() =>
      expect(
        runTest(Effect.fail(new Typed({ message: "typed failure" })))
      ).rejects.toThrow("typed failure")
    )
  );

  it.live("rejects with a defect", () =>
    Effect.promise(() =>
      expect(runTest(Effect.die(new Error("boom")))).rejects.toThrow("boom")
    )
  );
});

describe("flakyTest", () => {
  it.live("retries until the Effect passes", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const result = yield* flakyTest(
        Ref.updateAndGet(attempts, (n) => n + 1).pipe(
          Effect.flatMap((n) =>
            n < 3 ? Effect.fail("flaky") : Effect.succeed(n)
          )
        )
      );
      expect(result).toBe(3);
    })
  );
});

layer(Counter.layer)("layer", (it) => {
  it.effect("builds the layer once for the block", () =>
    Effect.gen(function* () {
      const counter = yield* Counter;
      expect(yield* counter.next).toBe(1);
      expect(Counter.builds.count).toBe(1);
    })
  );

  it.effect("shares the built service across tests", () =>
    Effect.gen(function* () {
      const counter = yield* Counter;
      expect(yield* counter.next).toBe(2);
      expect(Counter.builds.count).toBe(1);
    })
  );

  it.effect("still provides TestClock", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.sleep("1 day"));
      yield* TestClock.adjust("1 day");
      yield* Fiber.join(fiber);
    })
  );
});

describe("after the layer block", () => {
  it("released the block's layer", () => {
    expect(Counter.releases.count).toBe(1);
  });
});
