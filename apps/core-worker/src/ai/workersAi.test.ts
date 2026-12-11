import { describe, expect, test } from "bun:test";
import { OpFailure } from "../opFailure";
import type { WorkersAiRunOptions } from "./aiGateway";
import { runWithAiUsage } from "./aiUsage";
import { runWorkersAi, type WorkersAiEnv } from "./workersAi";

const CALL = {
  functionId: "test.fn",
  input: { prompt: "hi" },
  model: "@cf/test/model",
};

const envAnswering = (
  answer: () => Promise<unknown>,
  seen: { options?: WorkersAiRunOptions } = {}
): WorkersAiEnv => ({
  AI: {
    run: (_model, _input, options) => {
      seen.options = options;
      return answer();
    },
  },
  AI_GATEWAY_ID: "teak-test",
});

const failure = (env: WorkersAiEnv, call = CALL) =>
  runWorkersAi(env, call).then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error
  );

describe("runWorkersAi", () => {
  test("answers what Workers AI answered", async () => {
    const env = envAnswering(() => Promise.resolve({ response: "ok" }));
    expect(await runWorkersAi(env, CALL)).toEqual({ response: "ok" });
  });

  test("takes an answer or a throw that comes without a Promise", async () => {
    const plain = { AI: { run: () => "plain" } } as unknown as WorkersAiEnv;
    expect(await runWorkersAi(plain, CALL)).toBe("plain");
    const busy = Object.assign(new Error("busy"), { status: 429 });
    const throwing = {
      AI: {
        run: () => {
          throw busy;
        },
      },
    } as unknown as WorkersAiEnv;
    expect(((await failure(throwing)) as OpFailure).code).toBe("ai_capacity");
  });

  test("a busy Workers AI ends in the ai_capacity op failure, with the call's facts", async () => {
    const aiFacts = { validationRetryCount: 2 };
    for (const busy of [
      Object.assign(new Error("busy"), { status: 429 }),
      Object.assign(new Error("busy"), { code: 3040 }),
      new Error("3036: account limit"),
      new Error("Capacity temporarily exceeded"),
    ]) {
      const error = await failure(
        envAnswering(() => Promise.reject(busy)),
        { ...CALL, aiFacts } as typeof CALL
      );
      expect(error).toBeInstanceOf(OpFailure);
      expect((error as OpFailure).code).toBe("ai_capacity");
      expect((error as OpFailure).message).toBe(
        "workers_ai_capacity_exhausted"
      );
      expect((error as OpFailure).aiFacts).toEqual(aiFacts);
    }
  });

  test("a failure of Workers AI itself answers ai_capacity too", async () => {
    for (const broken of [
      Object.assign(new Error("boom"), { status: 503 }),
      new Error("5028: model retired"),
    ]) {
      const error = await failure(envAnswering(() => Promise.reject(broken)));
      expect((error as OpFailure).code).toBe("ai_capacity");
    }
  });

  test("any other error comes back as Workers AI threw it", async () => {
    const invalid = Object.assign(new Error("bad input"), { status: 400 });
    expect(await failure(envAnswering(() => Promise.reject(invalid)))).toBe(
      invalid
    );
  });

  test("without the AI binding it says so", async () => {
    const error = await failure({});
    expect((error as Error).message).toBe("workers_ai_not_configured");
  });

  test("tags the gateway call with its function, user and card", async () => {
    const seen: { options?: WorkersAiRunOptions } = {};
    const env = envAnswering(() => Promise.resolve("ok"), seen);
    await runWithAiUsage({ cardId: "card_1", userId: "user_1" }, () =>
      runWorkersAi(env, CALL)
    );
    expect(seen.options?.gateway.metadata).toEqual({
      cardId: "card_1",
      functionId: "test.fn",
      userId: "user_1",
    });
  });
});
