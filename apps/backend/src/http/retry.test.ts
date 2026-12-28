import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { type RetryPolicy, retrying } from "./retry";
import { failed } from "../test/effects";

const always = () => true;

const policy = (overrides: Partial<RetryPolicy> = {}): RetryPolicy => ({
  attempts: 3,
  delayMs: () => 0,
  isRetryable: always,
  ...overrides,
});

describe("withRetries", () => {
  it.live("answers the first try without retrying", () =>
    Effect.gen(function* () {
      const attempts: number[] = [];
      const value = yield* retrying((attempt) => {
        attempts.push(attempt);
        return Promise.resolve("ok");
      }, policy());
      expect(value).toBe("ok");
      expect(attempts).toEqual([1]);
    })
  );

  it.live("retries until a try succeeds, numbering each try from 1", () =>
    Effect.gen(function* () {
      const attempts: number[] = [];
      const value = yield* retrying((attempt) => {
        attempts.push(attempt);
        return attempt < 3
          ? Promise.reject(new Error(`try ${attempt}`))
          : Promise.resolve(attempt);
      }, policy());
      expect(value).toBe(3);
      expect(attempts).toEqual([1, 2, 3]);
    })
  );

  it.live(
    "stops at an error isRetryable refuses and throws that same error",
    () =>
      Effect.gen(function* () {
        const fatal = new Error("fatal");
        let tries = 0;
        const failure = yield* failed(
          retrying(
            () => {
              tries += 1;
              return Promise.reject(fatal);
            },
            policy({ isRetryable: (error) => error !== fatal })
          )
        );
        expect(failure).toBe(fatal);
        expect(tries).toBe(1);
      })
  );

  it.live("throws the last error, as it was, once every attempt is used", () =>
    Effect.gen(function* () {
      const errors: Error[] = [];
      const failure = yield* failed(
        retrying((attempt) => {
          const error = new Error(`try ${attempt}`);
          errors.push(error);
          return Promise.reject(error);
        }, policy())
      );
      expect(errors).toHaveLength(3);
      expect(failure).toBe(errors[2]);
    })
  );

  it.live("passes through a rejection that is not an Error", () =>
    Effect.gen(function* () {
      // Bindings and libraries can reject with anything; it must come out as is.
      const notAnError: unknown = { reason: "not an Error" };
      const failure = yield* failed(
        retrying(() => Promise.reject(notAnError), policy({ attempts: 2 }))
      );
      expect(failure).toBe(notAnError);
    })
  );

  it.live(
    "treats a synchronous throw or value from run like a rejection or result",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const run = (() => {
          calls += 1;
          if (calls === 1) {
            throw new Error("thrown before any Promise");
          }
          return "plain value";
        }) as unknown as () => Promise<string>;
        expect(yield* retrying(run, policy())).toBe("plain value");
        expect(calls).toBe(2);
      })
  );

  it.live("a single attempt never retries", () =>
    Effect.gen(function* () {
      let tries = 0;
      yield* failed(
        retrying(
          () => {
            tries += 1;
            return Promise.reject(new Error("once"));
          },
          policy({ attempts: 1 })
        )
      );
      expect(tries).toBe(1);
    })
  );

  it.live("waits delayMs(attempt) after each failed try", () =>
    Effect.gen(function* () {
      const asked: number[] = [];
      const startedAt: number[] = [];
      yield* retrying(
        (attempt) => {
          startedAt.push(performance.now());
          return attempt < 3
            ? Promise.reject(new Error("busy"))
            : Promise.resolve(attempt);
        },
        policy({
          delayMs: (attempt) => {
            asked.push(attempt);
            return 30 * attempt;
          },
        })
      );
      expect(asked).toEqual([1, 2]);
      expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(25);
      expect(startedAt[2] - startedAt[1]).toBeGreaterThanOrEqual(55);
    })
  );

  it.live("does not wait after the last failed try", () =>
    Effect.gen(function* () {
      const asked: number[] = [];
      yield* failed(
        retrying(
          () => Promise.reject(new Error("busy")),
          policy({
            attempts: 2,
            delayMs: (attempt) => {
              asked.push(attempt);
              return 0;
            },
          })
        )
      );
      expect(asked).toEqual([1]);
    })
  );
});

describe("retrying", () => {
  it.live("each run of the same Effect counts its tries from 1", () =>
    Effect.gen(function* () {
      const attempts: number[] = [];
      const program = retrying((attempt) => {
        attempts.push(attempt);
        return attempt < 2
          ? Promise.reject(new Error("busy"))
          : Promise.resolve(attempt);
      }, policy());
      expect(yield* program).toBe(2);
      expect(yield* program).toBe(2);
      expect(attempts).toEqual([1, 2, 1, 2]);
    })
  );
});
