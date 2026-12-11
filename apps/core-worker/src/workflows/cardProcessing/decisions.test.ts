import { describe, expect, test } from "bun:test";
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
import type { OpCaller } from "../deps";
import type { WorkflowTelemetry } from "../telemetry";
import { runDecision } from "./decisions";

const recordingTelemetry = () => {
  const events: Record<string, unknown>[] = [];
  const telemetry: WorkflowTelemetry = {
    flush: () => Promise.resolve(),
    record: (_name, properties) => {
      events.push(properties as Record<string, unknown>);
    },
  };
  return { events, telemetry };
};

const decide = async (
  answer: OpAnswer | OpCaller,
  options: { timeoutMs?: number; userId?: string } = {}
) => {
  const backend = createCardVault(makeCard());
  const fakes = createFakeOps(
    typeof answer === "function" ? {} : { "decide-card-type": answer }
  );
  const env = testEnv();
  const ops = typeof answer === "function" ? answer : fakes.ops;
  const { events, telemetry } = recordingTelemetry();
  const result = await runStep(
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
  );
  return { backend, events, fakes, result };
};

describe("decisions in card steps", () => {
  test("an invalid reply is no decision, recorded as an error", async () => {
    const { events, result } = await decide({ data: { nonsense: true } });
    expect(result).toBeNull();
    expect(events).toEqual([expect.objectContaining({ $ai_is_error: true })]);
  });

  test("a slow op is abandoned after the timeout", async () => {
    const { result } = await decide(() => new Promise(() => undefined), {
      timeoutMs: 5,
    });
    expect(result).toBeNull();
  });

  test("a card without an owner asks no one", async () => {
    const { fakes, result } = await decide(
      { data: { decision: null } },
      { userId: undefined }
    );
    expect(result).toBeNull();
    expect(fakes.calls).toEqual([]);
  });
});
