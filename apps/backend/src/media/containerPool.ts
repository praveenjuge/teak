import { Clock, Data, Effect, Random } from "effect";
import { tryCall } from "../boundary/call";
import { OpFailure } from "../ops/opFailure";
import {
  CONTAINER_READY_TIMEOUT_MS,
  INSTANCE_BUSY_STATUS,
} from "./mediaRenderer";

export class RendererUnavailable extends OpFailure {
  readonly reason: string;
  constructor(reason: string) {
    super("browser_unavailable", {
      message: `renderer_unavailable:${reason}`,
    });
    this.reason = reason;
  }
}

export class ContainerCallFailed extends Data.TaggedError(
  "ContainerCallFailed"
)<{ readonly cause: unknown }> {}

export type ContainerError = OpFailure | ContainerCallFailed;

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

/** How long every caller starts at the same instance (`warmStart`). */
export const WARM_START_WINDOW_MS = 5 * 60 * 1000;

/**
 * Where to start in `containerInstanceOrder` so calls close together land on
 * one instance. An idle Container sleeps after 90 seconds and takes seconds
 * to start, so a link's page, picture and saved copy shouldn't each wake a
 * different one. A busy instance still passes its caller on. The start moves
 * every window, so an instance that hangs can't hold up every call for long.
 */
export const warmStart = (size: number): Effect.Effect<number> =>
  Effect.map(
    Clock.currentTimeMillis,
    // Half a step in, so rounding never lands on the instance before.
    (now) => ((Math.floor(now / WARM_START_WINDOW_MS) % size) + 0.5) / size
  );

/**
 * Every instance once, starting where `random` (0 to 1) falls. The names are
 * Durable Object ids, so they never change.
 */
export const containerInstanceOrder = (
  size: number,
  random: number,
  prefix: ContainerPool["host"]
): string[] => {
  const start = Math.floor(random * size) % size;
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
  reasonPrefix: "" | "fetcher_";
  size: number;
}

export interface PoolRequest {
  body: () =>
    | Effect.Effect<{ body: BodyInit; contentType: string }, ContainerError>
    | Promise<{ body: BodyInit; contentType: string }>
    | { body: BodyInit; contentType: string };
  busyReason?: (response: Response) => Effect.Effect<string> | Promise<string>;
  headers?: Record<string, string>;
  path: string;
  timeoutMs: number;
}

export const poolPost = (
  pool: ContainerPool,
  request: PoolRequest,
  random: Effect.Effect<number> = Random.next
): Effect.Effect<Response, ContainerError> =>
  Effect.gen(function* () {
    const { namespace, reasonPrefix } = pool;
    if (!namespace) {
      return yield* new RendererUnavailable(`${reasonPrefix}binding_missing`);
    }
    let lastReason = "busy";
    const order = containerInstanceOrder(pool.size, yield* random, pool.host);
    for (const name of order) {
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
