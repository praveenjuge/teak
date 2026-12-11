import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { InvalidOpInput, OpFailure, OpInternal, opError } from "./opFailure";

describe("OpFailure", () => {
  test("is a tagged error that keeps its code, answer and message", () => {
    const failure = new OpFailure("source_not_found");
    expect(failure).toBeInstanceOf(Error);
    expect(failure._tag).toBe("OpFailure");
    expect(failure.code).toBe("source_not_found");
    expect(failure.message).toBe("source_not_found");
    expect(failure.answer).toEqual({ code: "NOT_FOUND", retryable: false });
  });

  test("carries a message, AI facts and a cause when given", () => {
    const cause = new Error("busy");
    const failure = new OpFailure("ai_capacity", {
      aiFacts: { validationRetryCount: 1 },
      cause,
      message: "workers_ai_capacity_exhausted",
    });
    expect(failure.message).toBe("workers_ai_capacity_exhausted");
    expect(failure.aiFacts).toEqual({ validationRetryCount: 1 });
    expect(failure.cause).toBe(cause);
    expect(failure.answer.retryable).toBe(false);
  });

  test("subclasses keep the tag, so catchTag handles them", async () => {
    const code = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* new InvalidOpInput("invalid_key");
      }).pipe(
        Effect.catchTag("OpFailure", (failure) =>
          Effect.succeed(`${failure.answer.code}:${failure.message}`)
        )
      )
    );
    expect(code).toBe("INVALID_INPUT:invalid_key");
  });

  test("runPromise rejects with the failure itself, so async callers still throw it", async () => {
    const failure = new OpFailure("vector_rate_limited");
    const rejected = await Effect.runPromise(Effect.fail(failure)).catch(
      (error: unknown) => error
    );
    expect(rejected).toBe(failure);
  });
});

describe("opError", () => {
  test("keeps an OpFailure and wraps anything else as OpInternal", () => {
    const failure = new OpFailure("source_changed");
    expect(opError(failure)).toBe(failure);
    const bug = new TypeError("boom");
    const internal = opError(bug);
    expect(internal).toBeInstanceOf(OpInternal);
    expect(internal._tag).toBe("OpInternal");
    expect((internal as OpInternal).cause).toBe(bug);
  });
});
