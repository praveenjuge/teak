import { Effect, Logger } from "effect";
import { MAX_BODY_BYTES, type makeFetcher } from "./handler";
import { FETCHER_JOB_HEADER } from "./protocol";

export const fetcherLogger = Logger.layer([Logger.consoleJson]);

const json = (status: number, body: unknown): Response =>
  Response.json(body, { status });

/**
 * Serves the fetcher's handler. Each request keeps its own clock (a streamed
 * hop runs for minutes), so Bun's idle timeout is off; when the Worker hangs
 * up, Bun cancels the response body, which gives back a streamed hop's slot.
 */
export const serveFetcher = (
  handle: ReturnType<typeof makeFetcher>,
  port: number,
  hostname = "0.0.0.0"
) =>
  Bun.serve({
    fetch(request, server) {
      server.timeout(request, 0);
      return Effect.runPromise(
        Effect.gen(function* () {
          const body = yield* Effect.promise(() => request.arrayBuffer());
          const job = request.headers.get(FETCHER_JOB_HEADER);
          return yield* handle(
            new Request(request.url, {
              headers: job === null ? {} : { [FETCHER_JOB_HEADER]: job },
              method: request.method,
              signal: request.signal,
              ...(request.method === "POST" ? { body } : {}),
            })
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("fetcher.request_failed", cause).pipe(
              Effect.as(json(500, { error: "internal" }))
            )
          ),
          Effect.provide(fetcherLogger)
        ),
        { signal: request.signal }
      );
    },
    hostname,
    // Each path's own cap answers in JSON; this only stops Bun buffering a
    // body far past the largest of them.
    maxRequestBodySize: MAX_BODY_BYTES + 1024 * 1024,
    port,
  });
