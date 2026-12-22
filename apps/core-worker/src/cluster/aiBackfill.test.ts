import { describe, expect, it } from "@teak/effect-test";
import { Effect, Fiber, Layer } from "effect";
import { ClusterWorkflowEngine, TestRunner } from "effect/cluster";
import { TestClock } from "effect/testing";
import type { BackgroundEnv } from "../workflows/runtime";
import {
  AI_BACKFILL_LANES,
  AiBackfillLane,
  AiBackfillWorkflow,
  AiBackfillWorkflowLive,
  ClusterWorkerEnv,
  laneOf,
  MAX_ATTEMPTS,
} from "./aiBackfill";

type Outcome =
  | { _tag: "Done" }
  | { _tag: "Dropped" }
  | { _tag: "Busy" }
  | { _tag: "Failed"; message: string };

const CARD = {
  attempt: 1,
  cardId: "card1",
  rev: 2,
  vault: "user_1",
};

const backfill = (outcomes: Outcome[]) => {
  const seen: { lane: string; cardId: string }[] = [];
  const lane = AiBackfillLane.toLayer({
    Backfill: ({ payload }) =>
      Effect.sync(() => {
        seen.push({ lane: laneOf(payload.cardId), cardId: payload.cardId });
        return outcomes[seen.length - 1] ?? { _tag: "Done" as const };
      }),
  });
  const layer = Layer.mergeAll(AiBackfillWorkflowLive, lane).pipe(
    Layer.provide(
      Layer.succeed(ClusterWorkerEnv, {} as unknown as BackgroundEnv)
    ),
    Layer.provideMerge(ClusterWorkflowEngine.layer),
    Layer.provideMerge(TestRunner.layer)
  );
  return Effect.promise(() =>
    Effect.gen(function* () {
      const run = yield* Effect.forkChild(AiBackfillWorkflow.execute(CARD));
      for (let step = 0; step < MAX_ATTEMPTS + 2; step++) {
        yield* TestClock.adjust(`${60 * MAX_ATTEMPTS} seconds`);
      }
      yield* Fiber.join(run);
      return seen;
    }).pipe(
      Effect.provide(layer),
      Effect.provide(TestClock.layer()),
      Effect.scoped,
      Effect.runPromise
    )
  );
};

describe("AI backfill on effect/workflow", () => {
  it.live("a card that backfills runs once on its lane", () =>
    Effect.gen(function* () {
      const seen = yield* backfill([{ _tag: "Done" }]);
      expect(seen).toEqual([{ cardId: "card1", lane: laneOf("card1") }]);
    })
  );

  it.live("busy Workers AI waits and tries again until it runs", () =>
    Effect.gen(function* () {
      const seen = yield* backfill([
        { _tag: "Busy" },
        { _tag: "Failed", message: "boom" },
        { _tag: "Done" },
      ]);
      expect(seen).toHaveLength(3);
    })
  );

  it.live("a dropped card ends at once", () =>
    Effect.gen(function* () {
      const seen = yield* backfill([{ _tag: "Dropped" }]);
      expect(seen).toHaveLength(1);
    })
  );

  it("cards spread over the lanes, each always on the same one", () => {
    const lanes = new Set(
      Array.from({ length: 50 }, (_, index) => laneOf(`card${index}`))
    );
    expect(lanes.size).toBe(AI_BACKFILL_LANES);
    expect(laneOf("card7")).toBe(laneOf("card7"));
  });
});
