import { describe, expect, mock, test } from "bun:test";
import { Duration, Effect, Exit, Fiber } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import {
  isAbortError,
  putParts,
  putUpload,
  runUpload,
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

/** `effect` sending over `fetch`. */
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
  test("PUTs the body with its type and no trace headers", async () => {
    const seen: Request[] = [];
    const fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Request(input, init));
      return ok({ ETag: '"one"' });
    });
    const response = await Effect.runPromise(
      withFetch(fetch, putUpload("https://up.example/a", blob(3), "image/png"))
    );
    expect(response.headers.etag).toBe('"one"');
    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.headers.get("content-type")).toBe("image/png");
    expect(seen[0]?.headers.get("traceparent")).toBeNull();
    expect((await seen[0]?.arrayBuffer())?.byteLength).toBe(3);
  });

  test("retries 5xx twice, 300 ms then 900 ms apart", async () => {
    const fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 503 }))
    );
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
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
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(Exit.isFailure(exit) && exit.cause.reasons[0]).toMatchObject({
      error: new UploadRefused({ status: 503 }),
    });
  });

  test("doesn't retry a refusal that won't change", async () => {
    const fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 403 }))
    );
    await expect(
      runUpload(withFetch(fetch, putUpload("https://up.example/a", blob(1))))
    ).rejects.toThrow("Upload failed with status 403");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("gives each attempt a deadline, then a readable error", async () => {
    const fetch = mock(stall);
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.exit(
            withFetch(fetch, putUpload("https://up.example/a", blob(1)))
          )
        );
        yield* TestClock.adjust(Duration.minutes(10));
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    const failure = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    expect(failure).toMatchObject({ error: new UploadTimedOut() });
    expect(new UploadTimedOut().message).toContain("stopped responding");
  });

  test("gives bigger bodies longer to send", () => {
    expect(Duration.toMillis(uploadAttemptTimeout(0))).toBe(60_000);
    expect(
      Duration.toMillis(uploadAttemptTimeout(8 * 1024 * 1024))
    ).toBeGreaterThan(Duration.toMillis(uploadAttemptTimeout(1024 * 1024)));
  });
});

describe("runUpload", () => {
  test("cancelling aborts the request in flight and rejects as an abort", async () => {
    const signals: AbortSignal[] = [];
    const fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) {
        signals.push(init.signal);
      }
      return stall(input, init);
    });
    const controller = new AbortController();
    const running = runUpload(
      withFetch(fetch, putUpload("https://up.example/a", blob(1))),
      controller.signal
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const error = await running.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(isAbortError(error)).toBe(true);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe("putParts", () => {
  test("sends parts at once up to the limit and records each with its ETag", async () => {
    let inFlight = 0;
    let most = 0;
    const fetch = mock(async (input: RequestInfo | URL) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Response(null, {
        status: 200,
        headers: { ETag: `"${String(input).at(-1)}"` },
      });
    });
    const recorded: unknown[] = [];
    const progress: number[] = [];
    await Effect.runPromise(
      withFetch(
        fetch,
        putParts({
          concurrency: 2,
          file: blob(5),
          onBytes: (bytes) => progress.push(bytes),
          parts: [1, 2, 3, 4, 5].map((partNumber) => ({
            partNumber,
            url: `https://up.example/${partNumber}`,
          })),
          partSize: 1,
          record: (part) => Effect.sync(() => recorded.push(part)),
        })
      )
    );
    expect(most).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(recorded).toContainEqual({ etag: '"3"', partNumber: 3, size: 1 });
    expect(progress.at(-1)).toBe(5);
  });
});
