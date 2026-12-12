import { Data, Effect } from "effect";
import { tryCall } from "../boundary/call";
import { OpFailure, runOpEffect } from "../opFailure";
import {
  CONTAINER_READY_TIMEOUT_MS,
  INSTANCE_BUSY_STATUS,
} from "./mediaRenderer";

/**
 * The renderer, link fetcher or browser didn't answer: the op answers
 * RENDERER_UNAVAILABLE, as `browser_unavailable` does.
 */
export class RendererUnavailable extends OpFailure {
  readonly reason: string;
  constructor(reason: string) {
    super("browser_unavailable", {
      message: `renderer_unavailable:${reason}`,
    });
    this.reason = reason;
  }
}

/**
 * Something around a Container call threw on its own: opening the body to
 * send, or reading the answer. The op answers INTERNAL and reports `cause`.
 */
export class ContainerCallFailed extends Data.TaggedError(
  "ContainerCallFailed"
)<{ readonly cause: unknown }> {}

/** What a Container call fails with. */
export type ContainerError = OpFailure | ContainerCallFailed;

/** `run` as an Effect: an OpFailure stays one, anything else is wrapped. */
export const containerStep = <A>(
  run: () => Promise<A> | A
): Effect.Effect<A, ContainerError> =>
  tryCall({
    try: run,
    catch: (cause) =>
      cause instanceof OpFailure ? cause : new ContainerCallFailed({ cause }),
  });

const DEFAULT_POOL_SIZE = 2;
const MAX_POOL_SIZE = 16;

/**
 * Added to a request's own timeout: a cold Container first starts and
 * reports its protocol, which `MediaRenderer` waits for.
 */
export const CONTAINER_START_ALLOWANCE_MS = CONTAINER_READY_TIMEOUT_MS + 10_000;

/** `*_INSTANCES` must match the Container's `max_instances` in Wrangler. */
export const containerPoolSize = (instances: string | undefined): number => {
  const parsed = Number(instances);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, MAX_POOL_SIZE)
    : DEFAULT_POOL_SIZE;
};

/**
 * Every instance once, starting at a random one. The names are Durable
 * Object ids, so they never change.
 */
export const containerInstanceOrder = (
  size: number,
  random: () => number,
  prefix: ContainerPool["host"]
): string[] => {
  const start = Math.floor(random() * size) % size;
  return Array.from(
    { length: size },
    (_, index) => `${prefix}-${(start + index) % size}`
  );
};

/**
 * Workers send a stream of unknown length as chunked. This gives it a
 * Content-Length (R2 and the Containers need one up front), and the stream
 * errors if the source sends more or fewer bytes than it declared.
 */
export const withFixedLength = (
  body: ReadableStream,
  length: number
): ReadableStream => {
  const { FixedLengthStream: FixedLength } = globalThis as unknown as {
    FixedLengthStream: typeof FixedLengthStream;
  };
  const { readable, writable } = new FixedLength(length);
  body.pipeTo(writable).catch(() => undefined);
  return readable;
};

export interface ContainerPool {
  host: "fetcher" | "renderer";
  namespace: DurableObjectNamespace | undefined;
  /** Prefixes each unavailable reason. */
  reasonPrefix: "" | "fetcher_";
  size: number;
}

export interface PoolRequest {
  /** Read once per instance tried, so a stream is opened fresh each time. */
  body: () =>
    | Effect.Effect<{ body: BodyInit; contentType: string }, ContainerError>
    | Promise<{ body: BodyInit; contentType: string }>
    | { body: BodyInit; contentType: string };
  /** Why an instance answered INSTANCE_BUSY_STATUS; the next is tried. */
  busyReason?: (response: Response) => Effect.Effect<string> | Promise<string>;
  /** Sent with the content type, such as a job's parameters. */
  headers?: Record<string, string>;
  path: string;
  /** Covers starting the Container and reading the response. */
  timeoutMs: number;
}

/**
 * Posts to the pool's instances in turn until one isn't busy and
 * answers its response. Fails with `RendererUnavailable` when the binding is
 * missing, a request fails or times out, or every instance is busy.
 */
export const poolPost = (
  pool: ContainerPool,
  request: PoolRequest,
  random: () => number = Math.random
): Effect.Effect<Response, ContainerError> =>
  Effect.gen(function* () {
    const { namespace, reasonPrefix } = pool;
    if (!namespace) {
      return yield* new RendererUnavailable(`${reasonPrefix}binding_missing`);
    }
    let lastReason = "busy";
    for (const name of containerInstanceOrder(pool.size, random, pool.host)) {
      const { body, contentType } = yield* containerStep(request.body).pipe(
        Effect.flatMap((value) =>
          Effect.isEffect(value) ? value : Effect.succeed(value)
        )
      );
      const response = yield* Effect.tryPromise({
        try: () =>
          namespace.get(namespace.idFromName(name)).fetch(
            new Request(`http://${pool.host}${request.path}`, {
              body,
              headers: { ...request.headers, "content-type": contentType },
              method: "POST",
              // Also bounds reading the response, after the fetch answers.
              signal: AbortSignal.timeout(request.timeoutMs),
            })
          ),
        catch: (error) =>
          new RendererUnavailable(
            error instanceof Error && error.name === "TimeoutError"
              ? `${reasonPrefix}timeout`
              : `${reasonPrefix}request_failed`
          ),
      }).pipe(
        Effect.tapError(() =>
          body instanceof ReadableStream
            ? Effect.promise(() => body.cancel().catch(() => undefined))
            : Effect.void
        )
      );
      if (response.status !== INSTANCE_BUSY_STATUS) {
        return response;
      }
      const { busyReason } = request;
      if (busyReason) {
        lastReason = yield* containerStep<string | Effect.Effect<string>>(() =>
          busyReason(response)
        ).pipe(
          Effect.flatMap((value) =>
            typeof value === "string" ? Effect.succeed(value) : value
          )
        );
      } else {
        lastReason = `${reasonPrefix}busy`;
        const body = response.body;
        if (body) {
          yield* Effect.tryPromise(() => body.cancel()).pipe(Effect.ignore);
        }
      }
    }
    return yield* new RendererUnavailable(lastReason);
  });

/** `poolPost` for async code, throwing what it threw before. */
export const postToPool = (
  pool: ContainerPool,
  request: PoolRequest,
  random: () => number = Math.random
): Promise<Response> => runOpEffect(poolPost(pool, request, random));
