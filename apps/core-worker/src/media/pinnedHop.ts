import {
  type PinnedFetch,
  SAFE_FETCH_TIMEOUT_MS,
  SsrfError,
} from "@teak/shared/files/ssrf";
import { Effect } from "effect";
import {
  FETCHER_HOP_PATH,
  FETCHER_HOP_REQUEST_HEADERS,
  FETCHER_HOP_RESPONSE_HEADERS,
  FETCHER_STREAM_PATH,
  type FetcherHopRequest,
} from "../../fetcher/src/protocol";
import { OpFailure } from "../opFailure";
import { CONTAINER_START_ALLOWANCE_MS } from "./containerPool";
import {
  discardResponse,
  fetcherPost,
  type LinkFetcherEnv,
} from "./linkFetcher";

const DEFAULT_HOP_MAX_BYTES = 1024 * 1024;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const hopHeaders = (init: RequestInit): FetcherHopRequest["headers"] => {
  const given = new Headers(init.headers);
  const headers: FetcherHopRequest["headers"] = {};
  for (const name of FETCHER_HOP_REQUEST_HEADERS) {
    const value = given.get(name);
    if (value !== null) {
      headers[name] = value;
    }
  }
  return headers;
};

const containerHop =
  (
    env: LinkFetcherEnv,
    mode:
      | { maxBytes: number; stream: false; timeoutMs?: number }
      | { maxBytes: number; stream: true; timeoutMs: number }
  ): PinnedFetch =>
  (url, addresses, init) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const timeoutMs = mode.timeoutMs ?? SAFE_FETCH_TIMEOUT_MS;
        const request: FetcherHopRequest = {
          addresses,
          headers: hopHeaders(init),
          maxBytes: mode.maxBytes,
          ...(init.method?.toUpperCase() === "HEAD"
            ? { method: "HEAD" as const }
            : {}),
          timeoutMs,
          url,
        };
        const response = yield* (
          mode.stream
            ? fetcherPost(
                env,
                FETCHER_STREAM_PATH,
                request,
                Math.random,
                timeoutMs + CONTAINER_START_ALLOWANCE_MS
              )
            : fetcherPost(env, FETCHER_HOP_PATH, request)
        ).pipe(
          Effect.mapError((error) =>
            error instanceof OpFailure ? error : error.cause
          )
        );
        if (response.status === 422) {
          const body = (yield* Effect.tryPromise(() => response.json()).pipe(
            Effect.catch(() => Effect.succeed(null))
          )) as {
            reason?: unknown;
          } | null;
          if (body?.reason === "blocked_url") {
            throw new SsrfError(
              "blocked_address",
              "The link fetcher refused the destination"
            );
          }
          throw new TypeError("fetch failed: link fetcher hop failed");
        }
        const status = Number(
          response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.status)
        );
        if (!(response.ok && status >= 200 && status <= 599)) {
          yield* discardResponse(response);
          throw new TypeError(
            `fetch failed: link fetcher status ${response.status}`
          );
        }
        const headers = new Headers();
        for (const [name, header] of [
          ["content-length", FETCHER_HOP_RESPONSE_HEADERS.contentLength],
          ["content-type", FETCHER_HOP_RESPONSE_HEADERS.contentType],
          ["location", FETCHER_HOP_RESPONSE_HEADERS.location],
        ] as const) {
          const value = response.headers.get(header);
          if (value !== null) {
            headers.set(name, value);
          }
        }
        if (NULL_BODY_STATUSES.has(status)) {
          yield* discardResponse(response);
          return new Response(null, { headers, status });
        }
        const body = mode.stream
          ? response.body
          : yield* Effect.promise(() => response.arrayBuffer());
        return new Response(body, { headers, status });
      }),
      { signal: init.signal ?? undefined }
    );

/**
 * A `PinnedFetch` that makes each hop from the link fetcher Container. Only
 * `accept` and `user-agent` travel with the request (and HEAD, when asked),
 * and at most `maxBytes` (plus one, so `readBodyWithLimit` sees an overflow)
 * come back. `timeoutMs` is the Container's limit for the hop.
 */
export const createContainerPinnedFetch = (
  env: LinkFetcherEnv,
  options: { maxBytes?: number; timeoutMs?: number } = {}
): PinnedFetch =>
  containerHop(env, {
    maxBytes: options.maxBytes ?? DEFAULT_HOP_MAX_BYTES,
    stream: false,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });

/**
 * The same hops, with each body streamed back as it arrives rather than
 * held: for a download larger than a hop may carry, like podcast audio.
 * `timeoutMs` bounds the whole hop, body included.
 */
export const createContainerStreamingFetch = (
  env: LinkFetcherEnv,
  options: { maxBytes: number; timeoutMs: number }
): PinnedFetch => containerHop(env, { ...options, stream: true });
