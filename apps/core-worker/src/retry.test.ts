import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { type RetryPolicy, retrying, withRetries } from "./retry";

const always = () => true;

const policy = (overrides: Partial<RetryPolicy> = {}): RetryPolicy => ({
  attempts: 3,
  delayMs: () => 0,
  isRetryable: always,
  ...overrides,
});

describe("withRetries", () => {
  test("answers the first try without retrying", async () => {
    const attempts: number[] = [];
    const value = await withRetries((attempt) => {
      attempts.push(attempt);
      return Promise.resolve("ok");
    }, policy());
    expect(value).toBe("ok");
    expect(attempts).toEqual([1]);
  });

  test("retries until a try succeeds, numbering each try from 1", async () => {
    const attempts: number[] = [];
    const value = await withRetries((attempt) => {
      attempts.push(attempt);
      return attempt < 3
        ? Promise.reject(new Error(`try ${attempt}`))
        : Promise.resolve(attempt);
    }, policy());
    expect(value).toBe(3);
    expect(attempts).toEqual([1, 2, 3]);
  });

  test("stops at an error isRetryable refuses and throws that same error", async () => {
    const fatal = new Error("fatal");
    let tries = 0;
    const failure = await withRetries(
      () => {
        tries += 1;
        return Promise.reject(fatal);
      },
      policy({ isRetryable: (error) => error !== fatal })
    ).catch((error: unknown) => error);
    expect(failure).toBe(fatal);
    expect(tries).toBe(1);
  });

  test("throws the last error, as it was, once every attempt is used", async () => {
    const errors: Error[] = [];
    const failure = await withRetries((attempt) => {
      const error = new Error(`try ${attempt}`);
      errors.push(error);
      return Promise.reject(error);
    }, policy()).catch((error: unknown) => error);
    expect(errors).toHaveLength(3);
    expect(failure).toBe(errors[2]);
  });

  test("passes through a rejection that is not an Error", async () => {
    // Bindings and libraries can reject with anything; it must come out as is.
    const notAnError: unknown = { reason: "not an Error" };
    const failure = await withRetries(
      () => Promise.reject(notAnError),
      policy({ attempts: 2 })
    ).catch((error: unknown) => error);
    expect(failure).toBe(notAnError);
  });

  test("treats a synchronous throw or value from run like a rejection or result", async () => {
    let calls = 0;
    const run = (() => {
      calls += 1;
      if (calls === 1) {
        throw new Error("thrown before any Promise");
      }
      return "plain value";
    }) as unknown as () => Promise<string>;
    expect(await withRetries(run, policy())).toBe("plain value");
    expect(calls).toBe(2);
  });

  test("a single attempt never retries", async () => {
    let tries = 0;
    await withRetries(
      () => {
        tries += 1;
        return Promise.reject(new Error("once"));
      },
      policy({ attempts: 1 })
    ).catch(() => undefined);
    expect(tries).toBe(1);
  });

  test("waits delayMs(attempt) after each failed try", async () => {
    const asked: number[] = [];
    const startedAt: number[] = [];
    await withRetries(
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
    // Timers can fire a little early or late; only the lower bound matters.
    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(25);
    expect(startedAt[2] - startedAt[1]).toBeGreaterThanOrEqual(55);
  });

  test("does not wait after the last failed try", async () => {
    const asked: number[] = [];
    await withRetries(
      () => Promise.reject(new Error("busy")),
      policy({
        attempts: 2,
        delayMs: (attempt) => {
          asked.push(attempt);
          return 0;
        },
      })
    ).catch(() => undefined);
    expect(asked).toEqual([1]);
  });
});

describe("retrying", () => {
  test("each run of the same Effect counts its tries from 1", async () => {
    const attempts: number[] = [];
    const program = retrying((attempt) => {
      attempts.push(attempt);
      return attempt < 2
        ? Promise.reject(new Error("busy"))
        : Promise.resolve(attempt);
    }, policy());
    expect(await Effect.runPromise(program)).toBe(2);
    expect(await Effect.runPromise(program)).toBe(2);
    expect(attempts).toEqual([1, 2, 1, 2]);
  });
});
