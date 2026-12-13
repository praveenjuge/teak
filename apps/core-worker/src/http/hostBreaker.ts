import { Cause, Context, Effect, Exit, Layer, Scope } from "effect";
import { CircuitBreaker } from "effect/persistence";

/**
 * One circuit per host for the sites card processing reads (social posts,
 * Vimeo, podcast feeds, site details). After `HOST_FAILURES_TO_OPEN` calls in
 * a row that a host didn't answer, calls to it fail at once for
 * `HOST_OPEN_FOR`, then one call probes it again.
 *
 * The circuits live in this isolate's memory, so each isolate learns on its
 * own. The breaker is built once at module load: its state is plain data, so
 * any request can use it.
 */
export const HOST_FAILURES_TO_OPEN = 5;
export const HOST_OPEN_FOR = "1 minute";
/** The longest a site's Retry-After keeps its circuit open. */
const HOST_MAX_OPEN_FOR = "10 minutes";
const HOST_IDLE_FOR = "15 minutes";

export const hostBreakerLayer: Layer.Layer<CircuitBreaker.CircuitBreaker> =
  CircuitBreaker.layer({
    tripPolicy: CircuitBreaker.consecutive(HOST_FAILURES_TO_OPEN),
    openDuration: HOST_OPEN_FOR,
    maxOpenDuration: HOST_MAX_OPEN_FOR,
  }).pipe(
    Layer.provide(
      CircuitBreaker.layerStoreMemory({ idleTimeToLive: HOST_IDLE_FOR })
    )
  );

const hostBreaker = Context.get(
  Effect.runSync(Layer.buildWithScope(hostBreakerLayer, Scope.makeUnsafe())),
  CircuitBreaker.CircuitBreaker
);

export const hostKey = (url: string): string =>
  URL.parse(url)?.hostname.toLowerCase() ?? url;

export type HostDown<E> = (error: E) => boolean;

export const throughHostCircuit =
  <E, E2>(
    url: string,
    isDown: HostDown<E>,
    refused: (error: CircuitBreaker.CircuitBreakerError) => E2
  ) =>
  <A, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | E2, R> =>
    effect.pipe(
      hostBreaker.execute({
        key: hostKey(url),
        classify: (exit) => {
          if (Exit.isSuccess(exit)) {
            return CircuitBreaker.success;
          }
          const error = Cause.findErrorOption(exit.cause);
          return error._tag === "Some" && isDown(error.value)
            ? CircuitBreaker.failure()
            : CircuitBreaker.ignored;
        },
      }),
      Effect.catchIf(
        (error): error is CircuitBreaker.CircuitBreakerError =>
          error instanceof CircuitBreaker.CircuitBreakerError,
        (error) => Effect.fail(refused(error))
      )
    );

export const hostCircuitState = (url: string) =>
  hostBreaker.state(hostKey(url));
