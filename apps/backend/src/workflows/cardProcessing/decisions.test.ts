import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  createCardVault,
  createFakeOps,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import type { FilesOpRunner } from "../filesOps";
import type { WorkflowTelemetry } from "../telemetry";
import { runDecision } from "./decisions";

const recordingTelemetry = () => {
  const events: Record<string, unknown>[] = [];
  const telemetry: WorkflowTelemetry = {
    flush: Effect.void,
    record: (_name, properties) => {
      events.push(properties as Record<string, unknown>);
    },
  };
  return { events, telemetry };
};

const decide = (
  answer: OpAnswer | FilesOpRunner,
  options: { timeoutMs?: number; userId?: string } = {}
) =>
  Effect.gen(function* () {
    const backend = createCardVault(makeCard());
    const fakes = createFakeOps(
      typeof answer === "function" ? {} : { "decide-card-type": answer }
    );
    const env = testEnv();
    const ops = typeof answer === "function" ? answer : fakes.ops;
    const { events, telemetry } = recordingTelemetry();
    const result = yield* Effect.promise(() =>
      runStep(
        runDecision(testJob(env, testDeps(env, backend.binding, ops)), {
          op: "decide-card-type",
          params: { content: "hi", rulesType: "text" },
          read: (data) =>
            data && typeof data === "object" && "decision" in data
              ? (data as { decision: unknown; usage?: unknown })
              : null,
          telemetry,
          ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
          userId: "userId" in options ? options.userId : USER_ID,
        })
      )
    );
    return { backend, events, fakes, result };
  });

describe("decisions in card steps", () => {
  it.live("an invalid reply is no decision, recorded as an error", () =>
    Effect.gen(function* () {
      const { events, result } = yield* decide({ data: { nonsense: true } });
      expect(result).toBeNull();
      expect(events).toEqual([expect.objectContaining({ $ai_is_error: true })]);
    })
  );

  it.live("a slow op is abandoned after the timeout", () =>
    Effect.gen(function* () {
      const { result } = yield* decide(() => Effect.never, {
        timeoutMs: 5,
      });
      expect(result).toBeNull();
    })
  );

  it.live("a card without an owner asks no one", () =>
    Effect.gen(function* () {
      const { fakes, result } = yield* decide(
        { data: { decision: null } },
        { userId: undefined }
      );
      expect(result).toBeNull();
      expect(fakes.calls).toEqual([]);
    })
  );
});
