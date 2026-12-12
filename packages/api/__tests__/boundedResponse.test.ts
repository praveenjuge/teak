import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  readResponseBlobWithinLimit,
  readResponseTextWithinLimit,
} from "../src/boundedResponse";

const streamingResponse = (onCancel: () => void, close = false) =>
  new Response(
    new ReadableStream<Uint8Array>({
      cancel: onCancel,
      start(controller) {
        controller.enqueue(new Uint8Array([65, 66, 67]));
        controller.enqueue(new Uint8Array([68, 69, 70]));
        if (close) {
          controller.close();
        }
      },
    }),
    { headers: { "content-type": "text/plain" } }
  );

describe("bounded response consumers", () => {
  test("reads responses that stay within the byte limit", async () => {
    await expect(
      Effect.runPromise(
        readResponseTextWithinLimit(
          streamingResponse(() => undefined, true),
          6
        )
      )
    ).resolves.toBe("ABCDEF");
  });

  test("cancels text streams before buffering past the limit", async () => {
    let cancelled = false;
    await expect(
      Effect.runPromise(
        readResponseTextWithinLimit(
          streamingResponse(() => {
            cancelled = true;
          }),
          5
        )
      )
    ).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  test("cancels blob streams before buffering past the limit", async () => {
    let cancelled = false;
    await expect(
      Effect.runPromise(
        readResponseBlobWithinLimit(
          streamingResponse(() => {
            cancelled = true;
          }),
          5
        )
      )
    ).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  test("rejects invalid limits", async () => {
    await expect(
      Effect.runPromise(
        readResponseTextWithinLimit(new Response("text"), Number.NaN).pipe(
          Effect.mapError((error) => error.cause)
        )
      )
    ).rejects.toThrow("maxBytes");
  });
});

test("interrupting a bounded read cancels the original stream", async () => {
  const abort = new AbortController();
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      pull: () => abort.abort(),
      cancel: () => {
        cancelled = true;
      },
    })
  );
  const result = await Effect.runPromiseExit(
    readResponseTextWithinLimit(response, 20),
    { signal: abort.signal }
  );
  expect(result._tag).toBe("Failure");
  expect(cancelled).toBe(true);
});
