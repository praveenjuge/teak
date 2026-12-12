import { Effect, Result } from "effect";
import {
  assertUrlStructureSafe,
  detectIpVersion,
  isBlockedIp,
  SsrfError,
} from "../../../../packages/shared/files/ssrf";
import type { FetchAssetDeps } from "./fetchAsset";
import {
  FETCHER_HOP_MAX_BYTES,
  FETCHER_HOP_MAX_TIMEOUT_MS,
  FETCHER_HOP_METHODS,
  FETCHER_HOP_REQUEST_HEADERS,
  FETCHER_STREAM_MAX_BYTES,
  FETCHER_STREAM_MAX_TIMEOUT_MS,
  type FetcherHopFailureReason,
  type FetcherHopRequest,
} from "./protocol";

const MAX_URL_LENGTH = 4096;
const MAX_ADDRESSES = 32;
const MAX_HEADER_VALUE_LENGTH = 512;

const isPositiveInteger = (value: unknown, max: number): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= max;

export const HOP_LIMITS = {
  buffered: {
    maxBytes: FETCHER_HOP_MAX_BYTES,
    timeoutMs: FETCHER_HOP_MAX_TIMEOUT_MS,
  },
  streamed: {
    maxBytes: FETCHER_STREAM_MAX_BYTES,
    timeoutMs: FETCHER_STREAM_MAX_TIMEOUT_MS,
  },
} as const;

export const parseFetcherHopRequest = (
  value: unknown,
  limits: (typeof HOP_LIMITS)[keyof typeof HOP_LIMITS] = HOP_LIMITS.buffered
): FetcherHopRequest | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { addresses, headers, maxBytes, method, timeoutMs, url } =
    value as Record<string, unknown>;
  if (
    !(
      method === undefined ||
      (FETCHER_HOP_METHODS as readonly unknown[]).includes(method)
    ) ||
    typeof url !== "string" ||
    !url ||
    url.length > MAX_URL_LENGTH ||
    !Array.isArray(addresses) ||
    addresses.length === 0 ||
    addresses.length > MAX_ADDRESSES ||
    addresses.some(
      (address) => typeof address !== "string" || detectIpVersion(address) === 0
    ) ||
    !isPositiveInteger(maxBytes, limits.maxBytes) ||
    !isPositiveInteger(timeoutMs, limits.timeoutMs) ||
    !headers ||
    typeof headers !== "object" ||
    Array.isArray(headers)
  ) {
    return null;
  }
  const allowed = new Set<string>(FETCHER_HOP_REQUEST_HEADERS);
  const entries = Object.entries(headers as Record<string, unknown>);
  if (
    entries.some(
      ([name, headerValue]) =>
        !allowed.has(name) ||
        typeof headerValue !== "string" ||
        headerValue.length > MAX_HEADER_VALUE_LENGTH
    )
  ) {
    return null;
  }
  return {
    addresses: addresses as string[],
    headers: Object.fromEntries(entries) as FetcherHopRequest["headers"],
    maxBytes,
    ...(method === "HEAD" ? { method: "HEAD" as const } : {}),
    timeoutMs,
    url,
  };
};

export type HopOutcome =
  | {
      body: Uint8Array;
      contentLength: string | null;
      contentType: string | null;
      location: string | null;
      ok: true;
      status: number;
    }
  | { ok: false; reason: FetcherHopFailureReason };

const readAtMost = Effect.fn("readAtMost")(function* (
  response: Response,
  limit: number
) {
  const body = response.body;
  if (!body) {
    return new Uint8Array(0);
  }
  const reader = yield* Effect.acquireRelease(
    Effect.try(() => body.getReader()),
    (reader) =>
      Effect.ignore(Effect.tryPromise(() => reader.cancel())).pipe(
        Effect.ensuring(Effect.sync(() => reader.releaseLock()))
      )
  );
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = yield* Effect.tryPromise(() => reader.read());
    if (done) {
      break;
    }
    const kept = value.subarray(0, limit - total);
    chunks.push(kept);
    total += kept.byteLength;
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}, Effect.scoped);

interface HopFacts {
  contentLength: string | null;
  contentType: string | null;
  location: string | null;
  status: number;
}

const factsOf = (response: Response): HopFacts => ({
  contentLength: response.headers.get("content-length"),
  contentType: response.headers.get("content-type"),
  location: response.headers.get("location"),
  status: response.status,
});

const openHop = Effect.fn("openHop")(function* (
  request: FetcherHopRequest,
  { pinnedFetch }: Pick<FetchAssetDeps, "pinnedFetch">,
  signal: AbortSignal
) {
  const attempt = Result.try(() => assertUrlStructureSafe(request.url));
  if (Result.isFailure(attempt)) {
    if (!(attempt.failure instanceof SsrfError)) {
      return yield* Effect.die(attempt.failure);
    }
    return yield* Effect.fail("blocked_url" as const);
  }
  if (request.addresses.some(isBlockedIp)) {
    return yield* Effect.fail("blocked_url" as const);
  }
  return yield* Effect.tryPromise({
    try: (interrupt) =>
      pinnedFetch(request.url, request.addresses, {
        headers: request.headers,
        method: request.method ?? "GET",
        redirect: "manual",
        signal: AbortSignal.any([signal, interrupt]),
      }),
    catch: () => "fetch_failed" as const,
  });
});

export const performHop = Effect.fn("performHop")(function* (
  request: FetcherHopRequest,
  deps: Pick<FetchAssetDeps, "pinnedFetch">,
  signal: AbortSignal
): Effect.fn.Return<HopOutcome> {
  const opened = yield* Effect.result(
    openHop(
      request,
      deps,
      AbortSignal.any([signal, AbortSignal.timeout(request.timeoutMs)])
    )
  );
  if (Result.isFailure(opened)) {
    return { ok: false, reason: opened.failure };
  }
  const response = opened.success;
  const read = yield* Effect.result(readAtMost(response, request.maxBytes + 1));
  return Result.isFailure(read)
    ? { ok: false, reason: "fetch_failed" }
    : { body: read.success, ok: true, ...factsOf(response) };
});

export type StreamedHopOutcome =
  | (HopFacts & { body: ReadableStream<Uint8Array>; ok: true })
  | { ok: false; reason: FetcherHopFailureReason };

/**
 * `performHop`, with the body passed on as it arrives: at most
 * `maxBytes + 1` bytes, then the upstream is cancelled. `done` runs once,
 * when the body ends, fails, is cancelled, or the hop never opens.
 */
export const performStreamedHop = Effect.fn("performStreamedHop")(function* (
  request: FetcherHopRequest,
  deps: Pick<FetchAssetDeps, "pinnedFetch">,
  signal: AbortSignal,
  done: () => void
): Effect.fn.Return<StreamedHopOutcome> {
  const lifetime = AbortSignal.any([
    signal,
    AbortSignal.timeout(request.timeoutMs),
  ]);
  const opened = yield* Effect.result(openHop(request, deps, lifetime));
  if (Result.isFailure(opened)) {
    done();
    return { ok: false, reason: opened.failure };
  }
  const response = opened.success;
  if (!response.body) {
    done();
    return {
      body: new ReadableStream({ start: (c) => c.close() }),
      ok: true,
      ...factsOf(response),
    };
  }
  // Stream callbacks outlive the request fiber.
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const reader = response.body.getReader();
  const limit = request.maxBytes + 1;
  let sent = 0;
  let finished = false;
  const finish = (reason?: unknown) =>
    Effect.suspend(() => {
      if (finished) {
        return Effect.void;
      }
      finished = true;
      lifetime.removeEventListener("abort", abort);
      done();
      return Effect.ignore(Effect.tryPromise(() => reader.cancel(reason))).pipe(
        Effect.ensuring(Effect.sync(() => reader.releaseLock()))
      );
    });
  let downstream: ReadableStreamDefaultController<Uint8Array>;
  const abort = () => {
    downstream.error(lifetime.reason);
    runFork(finish(lifetime.reason));
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      downstream = controller;
      if (lifetime.aborted) {
        abort();
      } else {
        lifetime.addEventListener("abort", abort, { once: true });
      }
    },
    cancel: (reason) => runPromise(finish(reason)),
    pull: (controller) =>
      runPromise(
        Effect.gen(function* () {
          const read = yield* Effect.result(
            Effect.tryPromise(() => reader.read())
          );
          if (finished) {
            return;
          }
          if (Result.isFailure(read)) {
            controller.error(read.failure.cause);
            return yield* finish(read.failure.cause);
          }
          const { done: ended, value } = read.success;
          if (!ended) {
            const kept = value.subarray(0, limit - sent);
            sent += kept.byteLength;
            controller.enqueue(kept);
          }
          if (ended || sent >= limit) {
            controller.close();
            yield* finish();
          }
        })
      ),
  });
  return { body, ok: true, ...factsOf(response) };
});
