import { afterEach, describe, expect, mock, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Cause, Effect, Exit, Fiber } from "effect";
import { importState } from "../ImportSection";
import { sendImportParts, type UploadPlan } from "../importUpload";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const answering = (
  answer: (url: string, init?: RequestInit) => Promise<Response>
) => {
  const fetched = mock((input: string | URL | Request, init?: RequestInit) =>
    answer(String(input), init)
  );
  globalThis.fetch = fetched as unknown as typeof fetch;
  return fetched;
};
/** An answer that never comes, unless the request is stopped. */
const stalled = (signals: AbortSignal[], init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    if (init?.signal) {
      signals.push(init.signal);
    }
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

const fileOf = (bytes: number) =>
  new File([new Uint8Array(bytes)], "bookmarks.html");
const planOf = (
  partNumbers: number[],
  uploadedParts: number[] = []
): UploadPlan => ({
  jobId: "job",
  partSize: 1,
  parts: partNumbers.map((partNumber) => ({
    partNumber,
    url: `https://uploads.example/${partNumber}`,
  })),
  uploadedParts,
});
const progress = () => mock((_percent: number) => Effect.void);
const recorder = () => mock((_part: unknown) => Effect.succeed(null));

describe("sendImportParts", () => {
  it.live("aborts and drains sibling uploads after the first failure", () =>
    Effect.gen(function* () {
      const siblings: AbortSignal[] = [];
      const fetched = answering((url, init) =>
        url.endsWith("/1")
          ? Promise.resolve(new Response(null, { status: 500 }))
          : stalled(siblings, init)
      );
      const failed = yield* Effect.flip(
        sendImportParts(fileOf(3), planOf([1, 2, 3]), progress(), recorder())
      );
      expect(failed).toMatchObject({
        message: "Upload failed with status 500",
      });
      expect(fetched).toHaveBeenCalledTimes(5);
      expect(siblings).toHaveLength(2);
      expect(siblings.every((signal) => signal.aborted)).toBe(true);
    })
  );

  it.live("cancelling stops every part in flight and reads as a cancel", () =>
    Effect.gen(function* () {
      const inFlight: AbortSignal[] = [];
      answering((_url, init) => stalled(inFlight, init));
      const recordPart = recorder();
      const sending = yield* Effect.forkChild(
        sendImportParts(fileOf(2), planOf([1, 2]), progress(), recordPart)
      );
      yield* Effect.sleep(5);
      yield* Fiber.interrupt(sending);
      const exit = yield* Fiber.await(sending);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true
      );
      expect(inFlight).toHaveLength(2);
      expect(inFlight.every((signal) => signal.aborted)).toBe(true);
      expect(recordPart).not.toHaveBeenCalled();
    })
  );

  it.live("retries transient multipart upload failures", () =>
    Effect.gen(function* () {
      const answers = [
        new Response(null, { status: 503 }),
        new Response(null, { headers: { ETag: '"part-1"' }, status: 200 }),
      ];
      const fetched = answering(() =>
        Promise.resolve(answers.shift() ?? Response.error())
      );
      const onProgress = progress();
      const recordPart = recorder();
      yield* sendImportParts(fileOf(1), planOf([1]), onProgress, recordPart);
      expect(fetched).toHaveBeenCalledTimes(2);
      expect(recordPart).toHaveBeenCalledWith({
        etag: '"part-1"',
        partNumber: 1,
        size: 1,
      });
      expect(onProgress).toHaveBeenCalledWith(0);
      expect(onProgress).toHaveBeenCalledWith(100);
    })
  );

  it.live(
    "refuses an uploaded part whose ETag is unreadable, so it is never recorded",
    () =>
      Effect.gen(function* () {
        answering(() => Promise.resolve(new Response(null, { status: 204 })));
        const recordPart = recorder();
        const failed = yield* Effect.flip(
          sendImportParts(fileOf(1), planOf([1]), progress(), recordPart)
        );
        expect(failed).toMatchObject({
          message: "Upload part 1 returned no ETag",
        });
        expect(recordPart).not.toHaveBeenCalled();
      })
  );

  it.live(
    "a resumed upload counts recorded parts and only counts a new part once it is recorded",
    () =>
      Effect.gen(function* () {
        answering(() =>
          Promise.resolve(
            new Response(null, { headers: { ETag: '"part-2"' }, status: 200 })
          )
        );
        const onProgress = progress();
        const failed = yield* Effect.flip(
          sendImportParts(fileOf(2), planOf([2], [1]), onProgress, () =>
            Effect.fail(new Error("offline"))
          )
        );
        expect(failed).toMatchObject({ message: "offline" });
        expect(onProgress.mock.calls).toEqual([[50]]);
      })
  );
});

describe("importState", () => {
  const job = (status: string) =>
    ({
      createdCount: 0,
      failedCount: 0,
      id: "job",
      mode: "pocket",
      parsedCount: 0,
      phase: status,
      processedCount: 0,
      reportAvailable: false,
      skippedCount: 0,
      status,
      updatedAt: 0,
    }) as Parameters<typeof importState>[0];
  const pending = { mode: "pocket" as const, name: "export.csv", size: 1 };

  test("rests with no import and nothing chosen", () => {
    expect(importState(null, false, null).kind).toBe("idle");
    expect(importState(job("completed"), false, null).kind).toBe("idle");
  });

  test("an uploading job with no transfer running was interrupted", () => {
    expect(importState(job("uploading"), false, null)).toEqual({
      job: job("uploading"),
      kind: "interrupted",
    });
  });

  test("a chosen file for an interrupted upload resumes it", () => {
    expect(importState(job("uploading"), false, pending)).toEqual({
      kind: "confirming",
      pending,
      resume: true,
    });
    expect(importState(job("failed"), false, pending)).toEqual({
      kind: "confirming",
      pending,
      resume: false,
    });
  });

  test("server phases run whether or not this client is uploading", () => {
    expect(importState(job("parsing"), false, null)).toEqual({
      job: job("parsing"),
      kind: "running",
    });
  });

  test("a new upload shows Uploading, not the last import's failure", () => {
    const state = importState(job("failed"), true, null);
    expect(state.kind).toBe("running");
    expect(state.kind === "running" && state.job.phase).toBe("Uploading");
  });
});
