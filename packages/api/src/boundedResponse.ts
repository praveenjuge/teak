import { Effect } from "effect";

class ResponseSizeLimitError extends Error {}

/** Refuse the first excess chunk before the consumer can buffer it. */
const consumeResponseWithinLimit = <T>(
  response: Response,
  maxBytes: number,
  consume: (boundedResponse: Response) => Promise<T>
) =>
  Effect.tryPromise((signal) => {
    if (!(Number.isFinite(maxBytes) && maxBytes >= 0)) {
      throw new RangeError("maxBytes must be a non-negative finite number");
    }
    if (!response.body) {
      return consume(response);
    }
    let bytesRead = 0;
    const boundedBody = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytesRead += chunk.byteLength;
          if (bytesRead > maxBytes) {
            throw new ResponseSizeLimitError();
          }
          controller.enqueue(chunk);
        },
      }),
      { signal }
    );
    return consume(new Response(boundedBody, { headers: response.headers }));
  }).pipe(
    Effect.catchIf(
      (error) => error.cause instanceof ResponseSizeLimitError,
      () => Effect.succeed(null)
    )
  );

export const readResponseBlobWithinLimit = (
  response: Response,
  maxBytes: number
) =>
  consumeResponseWithinLimit(response, maxBytes, (bounded) => bounded.blob());

export const readResponseTextWithinLimit = (
  response: Response,
  maxBytes: number
) =>
  consumeResponseWithinLimit(response, maxBytes, (bounded) => bounded.text());
