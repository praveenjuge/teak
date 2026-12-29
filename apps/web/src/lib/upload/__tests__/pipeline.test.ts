import { describe, expect, mock, test } from "bun:test";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Cause, Deferred, Duration, Effect, Exit, Fiber } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import {
  putParts,
  putUpload,
  UploadRefused,
  UploadTimedOut,
  uploadAttemptTimeout,
} from "../pipeline";

type Fetch = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

const stall: Fetch = (_input, init) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted", "AbortError"));
    });
  });

const ok = (headers: Record<string, string> = {}) =>
  Promise.resolve(new Response(null, { status: 200, headers }));

const withFetch = <A, E>(
  fetch: Fetch,
  effect: Effect.Effect<A, E, HttpClient.HttpClient>
) =>
  effect.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(
      FetchHttpClient.Fetch,
      fetch as typeof globalThis.fetch
    )
  );

const blob = (bytes: number) => new Blob([new Uint8Array(bytes)]);

describe("putUpload", () => {
  it.live("PUTs the body with its type and no trace headers", () =>
    Effect.gen(function* () {
      const seen: Request[] = [];
      const fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(new Request(input, init));
        return ok({ ETag: '"one"' });
      });
      const response = yield* withFetch(
        fetch,
        putUpload("https://up.example/a", blob(3), "image/png")
      );
      expect(response.headers.etag).toBe('"one"');
      expect(seen[0]?.method).toBe("PUT");
      expect(seen[0]?.headers.get("content-type")).toBe("image/png");
      expect(seen[0]?.headers.get("traceparent")).toBeNull();
      expect(
        (yield* Effect.promise(() => seen[0]?.arrayBuffer()))?.byteLength
      ).toBe(3);
    })
  );

  it.effect("retries 5xx twice, 300 ms then 900 ms apart", () =>
    Effect.gen(function* () {
      const fetch = mock(() =>
        Promise.resolve(new Response(null, { status: 503 }))
      );
      const exit = yield* Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.exit(
            withFetch(fetch, putUpload("https://up.example/a", blob(1)))
          )
        );
        yield* TestClock.adjust("299 millis");
        expect(fetch).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust("1 millis");
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* TestClock.adjust("900 millis");
        return yield* Fiber.join(fiber);
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(Exit.isFailure(exit) && exit.cause.reasons[0]).toMatchObject({
        error: new UploadRefused({ status: 503 }),
      });
    })
  );

  it.live("doesn't retry a refusal that won't change", () =>
    Effect.gen(function* () {
      const fetch = mock(() =>
        Promise.resolve(new Response(null, { status: 403 }))
      );
      expect(
        yield* Effect.flip(
          withFetch(fetch, putUpload("https://up.example/a", blob(1)))
        )
      ).toMatchObject({ message: "Upload failed with status 403" });
      expect(fetch).toHaveBeenCalledTimes(1);
    })
  );

  it.effect("gives each attempt a deadline, then a readable error", () =>
    Effect.gen(function* () {
      const fetch = mock(stall);
      const exit = yield* Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.exit(
            withFetch(fetch, putUpload("https://up.example/a", blob(1)))
          )
        );
        yield* TestClock.adjust(Duration.minutes(10));
        return yield* Fiber.join(fiber);
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      const failure = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
      expect(failure).toMatchObject({ error: new UploadTimedOut() });
      expect(new UploadTimedOut().message).toContain("stopped responding");
    })
  );

  test("gives bigger bodies longer to send", () => {
    expect(Duration.toMillis(uploadAttemptTimeout(0))).toBe(60_000);
    expect(
      Duration.toMillis(uploadAttemptTimeout(8 * 1024 * 1024))
    ).toBeGreaterThan(Duration.toMillis(uploadAttemptTimeout(1024 * 1024)));
  });
});

describe("a cancelled upload", () => {
  it.live("aborts the request in flight and isn't tried again", () =>
    Effect.gen(function* () {
      const signals: AbortSignal[] = [];
      const fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) {
          signals.push(init.signal);
        }
        return stall(input, init);
      });
      const running = yield* Effect.forkChild(
        withFetch(fetch, putUpload("https://up.example/a", blob(1)))
      );
      yield* Effect.sleep(5);
      yield* Fiber.interrupt(running);
      const exit = yield* Fiber.await(running);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true
      );
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
    })
  );
});

describe("putParts", () => {
  it.live(
    "sends parts at once up to the limit and records each with its ETag",
    () =>
      Effect.gen(function* () {
        let inFlight = 0;
        let most = 0;
        const fetch = mock((input: RequestInfo | URL) =>
          Effect.runPromise(
            Effect.gen(function* () {
              inFlight += 1;
              most = Math.max(most, inFlight);
              yield* Effect.sleep(5);
              inFlight -= 1;
              return new Response(null, {
                status: 200,
                headers: { ETag: `"${String(input).at(-1)}"` },
              });
            })
          )
        );
        const recorded: unknown[] = [];
        const progress: number[] = [];
        yield* withFetch(
          fetch,
          putParts({
            concurrency: 2,
            file: blob(5),
            onBytes: (bytes) =>
              Effect.sync(() => {
                progress.push(bytes);
              }),
            parts: [1, 2, 3, 4, 5].map((partNumber) => ({
              partNumber,
              url: `https://up.example/${partNumber}`,
            })),
            partSize: 1,
            record: (part) => Effect.sync(() => recorded.push(part)),
          })
        );
        expect(most).toBe(2);
        expect(fetch).toHaveBeenCalledTimes(5);
        expect(recorded).toContainEqual({
          etag: '"3"',
          partNumber: 3,
          size: 1,
        });
        expect(progress.at(-1)).toBe(5);
      })
  );

  it.live("sends the next part while an earlier one is being recorded", () =>
    Effect.gen(function* () {
      const fetch = mock(() => ok({ ETag: '"part"' }));
      const recorded = yield* Deferred.make<void>();
      const fiber = yield* Effect.forkChild(
        withFetch(
          fetch,
          putParts({
            concurrency: 1,
            file: blob(3),
            onBytes: () => Effect.void,
            parts: [1, 2, 3].map((partNumber) => ({
              partNumber,
              url: `https://up.example/${partNumber}`,
            })),
            partSize: 1,
            record: () => Deferred.await(recorded),
          })
        )
      );
      yield* Effect.sleep(50);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(recorded, undefined);
      yield* Fiber.join(fiber);
    })
  );
});
