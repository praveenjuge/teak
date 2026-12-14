import { afterEach, describe, expect, mock, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import.meta.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
const { callV1, runV1, setAppApiTokenSource, v1 } = await import(
  "@/lib/appApi"
);
const { sendV1Write } = await import("@/lib/appQueries");
setAppApiTokenSource(() => Effect.succeed("token"));

const realFetch = globalThis.fetch;
const answering = (response: () => Response | Promise<Response>) => {
  globalThis.fetch = mock(
    async () => await response()
  ) as unknown as typeof fetch;
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("typed /v1 failures", () => {
  test("a refusal is a V1Refusal with its code and other fields", async () => {
    answering(() =>
      Response.json(
        { code: "ACCOUNT_UNAVAILABLE", error: "No account", reason: "x" },
        { status: 403 }
      )
    );
    const error = await callV1("getMe", {}).catch((e: unknown) => e);
    expect(error).toMatchObject({
      _tag: "V1Refusal",
      code: "ACCOUNT_UNAVAILABLE",
      details: { reason: "x" },
      message: "No account",
      operationId: "getMe",
      status: 403,
    });
    expect((error as { data: unknown }).data).toEqual({
      code: "ACCOUNT_UNAVAILABLE",
      message: "No account",
      reason: "x",
    });
  });

  test("an answer with no code is a V1Failed", async () => {
    answering(() => Response.json({ error: "Server Error" }, { status: 500 }));
    const error = await callV1("getMe", {}).catch((e: unknown) => e);
    expect(error).toMatchObject({
      _tag: "V1Failed",
      operationId: "getMe",
      status: 500,
    });
  });

  test("screens can catch a refusal by its tag", async () => {
    answering(() =>
      Response.json({ code: "NOT_FOUND", error: "Gone" }, { status: 404 })
    );
    const answer = await runV1(
      v1("getCard", { params: { cardId: "c1" } }).pipe(
        Effect.catchTag("V1Refusal", (refusal) => Effect.succeed(refusal.code))
      )
    );
    expect(answer).toBe("NOT_FOUND");
  });

  test("a call stopped by its signal rejects with the signal's reason", async () => {
    answering(() => new Promise<Response>(() => undefined));
    const controller = new AbortController();
    const call = callV1("getMe", {}, { signal: controller.signal });
    controller.abort(new DOMException("late", "TimeoutError"));
    const error = await call.catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("TimeoutError");
  });

  test("a write that times out is a V1WriteTimedOut", async () => {
    answering(() => new Promise<Response>(() => undefined));
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const write = yield* Effect.forkChild(
          Effect.flip(
            sendV1Write(
              "deleteCard" as never,
              { params: { cardId: "c1" } } as never
            )
          )
        );
        yield* TestClock.adjust("1 hour");
        return yield* Fiber.join(write);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(error).toMatchObject({
      _tag: "V1WriteTimedOut",
      message: "deleteCard took too long to answer",
    });
  });
});

describe("the device list read", () => {
  test("a stalled answer fails instead of loading forever", async () => {
    answering(() => new Promise<Response>(() => undefined));
    const { accountQueries } = await import("@/lib/queries/account");
    const { makeAppStore } = await import("@/lib/appQueryClient");
    const { queryFn, queryKey, initialPageParam } = accountQueries.sessions();
    if (typeof queryFn !== "function") {
      throw new Error("The sessions read should run");
    }
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const read = yield* Effect.forkChild(
          Effect.result(
            queryFn({
              client: makeAppStore(),
              pageParam: initialPageParam,
              queryKey,
            } as never)
          )
        );
        yield* TestClock.adjust("29 seconds");
        const early = read.pollUnsafe();
        yield* TestClock.adjust("2 seconds");
        return { early, late: yield* Fiber.join(read) };
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(outcome.early).toBeUndefined();
    expect(outcome.late._tag).toBe("Failure");
  });
});
