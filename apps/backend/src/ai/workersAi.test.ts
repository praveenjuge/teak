import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { OpFailure } from "../ops/opFailure";
import { failed } from "../test/effects";
import { aiCall, provideAi } from "./aiEffect";
import type { WorkersAiRunOptions } from "./aiGateway";
import { withAiUsage } from "./aiUsage";
import type { WorkersAiEnv } from "./workersAi";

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

const answering = (env: WorkersAiEnv, call = CALL) =>
  aiCall(call).pipe(provideAi(env));

const failure = (env: WorkersAiEnv, call = CALL) =>
  failed(answering(env, call));

describe("aiCall", () => {
  it.live("answers what Workers AI answered", () =>
    Effect.gen(function* () {
      const env = envAnswering(() => Promise.resolve({ response: "ok" }));
      expect(yield* answering(env, CALL)).toEqual({
        response: "ok",
      });
    })
  );

  it.live("takes an answer or a throw that comes without a Promise", () =>
    Effect.gen(function* () {
      const plain = { AI: { run: () => "plain" } } as unknown as WorkersAiEnv;
      expect(yield* answering(plain, CALL)).toBe("plain");
      const busy = Object.assign(new Error("busy"), { status: 429 });
      const throwing = {
        AI: {
          run: () => {
            throw busy;
          },
        },
      } as unknown as WorkersAiEnv;
      expect(((yield* failure(throwing)) as OpFailure).code).toBe(
        "ai_capacity"
      );
    })
  );

  it.live(
    "a busy Workers AI ends in the ai_capacity op failure, with the call's facts",
    () =>
      Effect.gen(function* () {
        const aiFacts = { validationRetryCount: 2 };
        for (const busy of [
          Object.assign(new Error("busy"), { status: 429 }),
          Object.assign(new Error("busy"), { code: 3040 }),
          new Error("3036: account limit"),
          new Error("Capacity temporarily exceeded"),
        ]) {
          const error = yield* failure(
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
      })
  );

  it.live("a failure of Workers AI itself answers ai_capacity too", () =>
    Effect.gen(function* () {
      for (const broken of [
        Object.assign(new Error("boom"), { status: 503 }),
        new Error("5028: model retired"),
      ]) {
        const error = yield* failure(
          envAnswering(() => Promise.reject(broken))
        );
        expect((error as OpFailure).code).toBe("ai_capacity");
      }
    })
  );

  it.live("any other error comes back as Workers AI threw it", () =>
    Effect.gen(function* () {
      const invalid = Object.assign(new Error("bad input"), { status: 400 });
      expect(yield* failure(envAnswering(() => Promise.reject(invalid)))).toBe(
        invalid
      );
    })
  );

  it.live("without the AI binding it says so", () =>
    Effect.gen(function* () {
      const error = yield* failure({});
      expect((error as Error).message).toBe("workers_ai_not_configured");
    })
  );

  it.live("tags the gateway call with its function, user and card", () =>
    Effect.gen(function* () {
      const seen: { options?: WorkersAiRunOptions } = {};
      const env = envAnswering(() => Promise.resolve("ok"), seen);
      yield* answering(env, CALL).pipe(
        withAiUsage({ cardId: "card_1", userId: "user_1" })
      );
      expect(seen.options?.gateway.metadata).toEqual({
        cardId: "card_1",
        functionId: "test.fn",
        userId: "user_1",
      });
    })
  );
});
