import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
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
  it.live("reads responses that stay within the byte limit", () =>
    Effect.promise(() =>
      expect(
        Effect.runPromise(
          readResponseTextWithinLimit(
            streamingResponse(() => undefined, true),
            6
          )
        )
      ).resolves.toBe("ABCDEF")
    )
  );

  it.live("cancels text streams before buffering past the limit", () =>
    Effect.gen(function* () {
      let cancelled = false;
      yield* Effect.promise(() =>
        expect(
          Effect.runPromise(
            readResponseTextWithinLimit(
              streamingResponse(() => {
                cancelled = true;
              }),
              5
            )
          )
        ).resolves.toBeNull()
      );
      expect(cancelled).toBe(true);
    })
  );

  it.live("cancels blob streams before buffering past the limit", () =>
    Effect.gen(function* () {
      let cancelled = false;
      yield* Effect.promise(() =>
        expect(
          Effect.runPromise(
            readResponseBlobWithinLimit(
              streamingResponse(() => {
                cancelled = true;
              }),
              5
            )
          )
        ).resolves.toBeNull()
      );
      expect(cancelled).toBe(true);
    })
  );

  it.live("rejects invalid limits", () =>
    Effect.promise(() =>
      expect(
        Effect.runPromise(
          readResponseTextWithinLimit(new Response("text"), Number.NaN).pipe(
            Effect.mapError((error) => error.cause)
          )
        )
      ).rejects.toThrow("maxBytes")
    )
  );
});

it.live("interrupting a bounded read cancels the original stream", () =>
  Effect.gen(function* () {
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
    const result = yield* Effect.promise(() =>
      Effect.runPromiseExit(readResponseTextWithinLimit(response, 20), {
        signal: abort.signal,
      })
    );
    expect(result._tag).toBe("Failure");
    expect(cancelled).toBe(true);
  })
);
