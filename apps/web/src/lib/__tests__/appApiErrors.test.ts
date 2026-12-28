import { afterEach, describe, expect, mock } from "bun:test";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";

import.meta.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
const { appCall, setAppApiTokenSource } = await import("@/lib/appApi");
const { sendV1Write } = await import("@/lib/appQueries");
setAppApiTokenSource(() => Effect.succeed("token"));

const realFetch = globalThis.fetch;
const answering = (response: () => Response | Promise<Response>) => {
  globalThis.fetch = mock(() =>
    Promise.try(response)
  ) as unknown as typeof fetch;
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("typed /v1 failures", () => {
  it.live("a refusal is a V1Refusal with its code and other fields", () =>
    Effect.gen(function* () {
      answering(() =>
        Response.json(
          { code: "ACCOUNT_UNAVAILABLE", error: "No account", reason: "x" },
          { status: 403 }
        )
      );
      const error = yield* Effect.flip(appCall("getMe", {}));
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
    })
  );

  it.live("an answer with no code is a V1Failed", () =>
    Effect.gen(function* () {
      answering(() =>
        Response.json({ error: "Server Error" }, { status: 500 })
      );
      const error = yield* Effect.flip(appCall("getMe", {}));
      expect(error).toMatchObject({
        _tag: "V1Failed",
        operationId: "getMe",
        status: 500,
      });
    })
  );

  it.live("screens can catch a refusal by its tag", () =>
    Effect.gen(function* () {
      answering(() =>
        Response.json({ code: "NOT_FOUND", error: "Gone" }, { status: 404 })
      );
      const answer = yield* appCall("getCard", {
        params: { cardId: "c1" },
      }).pipe(
        Effect.catchTag("V1Refusal", (refusal) => Effect.succeed(refusal.code))
      );
      expect(answer).toBe("NOT_FOUND");
    })
  );

  it.live("an interrupted call takes its request with it", () =>
    Effect.gen(function* () {
      let signal: AbortSignal | null | undefined;
      globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
        signal = init?.signal;
        return new Promise<Response>(() => undefined);
      }) as unknown as typeof fetch;
      const call = yield* Effect.forkChild(appCall("getMe", {}));
      yield* Effect.sleep(20);
      expect(signal?.aborted).toBe(false);
      yield* Fiber.interrupt(call);
      expect(signal?.aborted).toBe(true);
    })
  );

  it.effect("a write that times out is a V1WriteTimedOut", () =>
    Effect.gen(function* () {
      answering(() => new Promise<Response>(() => undefined));
      const error = yield* Effect.gen(function* () {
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
      });
      expect(error).toMatchObject({
        _tag: "V1WriteTimedOut",
        message: "deleteCard took too long to answer",
      });
    })
  );
});

describe("the device list read", () => {
  it.effect("a stalled answer fails instead of loading forever", () =>
    Effect.gen(function* () {
      answering(() => new Promise<Response>(() => undefined));
      const { accountQueries } = yield* Effect.promise(
        () => import("@/lib/queries/account")
      );
      const { makeAppStore } = yield* Effect.promise(
        () => import("@/lib/appQueryClient")
      );
      const { queryFn, queryKey, initialPageParam } = accountQueries.sessions();
      if (typeof queryFn !== "function") {
        throw new Error("The sessions read should run");
      }
      const outcome = yield* Effect.gen(function* () {
        const client = yield* makeAppStore();
        const read = yield* Effect.forkChild(
          Effect.result(
            queryFn({
              client,
              pageParam: initialPageParam,
              queryKey,
            } as never)
          )
        );
        yield* TestClock.adjust("29 seconds");
        const early = read.pollUnsafe();
        yield* TestClock.adjust("2 seconds");
        return { early, late: yield* Fiber.join(read) };
      });
      expect(outcome.early).toBeUndefined();
      expect(outcome.late._tag).toBe("Failure");
    })
  );
});
