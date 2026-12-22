import { Cause, Data, Effect } from "effect";

class ResponseSizeLimitError extends Data.TaggedError(
  "ResponseSizeLimitError"
) {}

/** Refuse the first excess chunk before the consumer can buffer it. */
const consumeResponseWithinLimit = <T>(
  response: Response,
  maxBytes: number,
  consume: (boundedResponse: Response) => Promise<T>
) =>
  Number.isFinite(maxBytes) && maxBytes >= 0
    ? Effect.tryPromise((signal) => {
        if (!response.body) {
          return consume(response);
        }
        let bytesRead = 0;
        const boundedBody = response.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              bytesRead += chunk.byteLength;
              if (bytesRead > maxBytes) {
                controller.error(new ResponseSizeLimitError());
                return;
              }
              controller.enqueue(chunk);
            },
          }),
          { signal }
        );
        return consume(
          new Response(boundedBody, { headers: response.headers })
        );
      }).pipe(
        Effect.catchIf(
          (error) => error.cause instanceof ResponseSizeLimitError,
          () => Effect.succeed(null)
        )
      )
    : Effect.fail(
        new Cause.UnknownError(
          new RangeError("maxBytes must be a non-negative finite number")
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
