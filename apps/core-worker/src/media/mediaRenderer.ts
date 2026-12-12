import { Cause, Effect, Exit, Fiber, Schedule } from "effect";
import {
  CONTAINER_BUSY_STATUS,
  RENDERER_PORT,
  RENDERER_PROTOCOL,
} from "../../container/src/protocol";
import { FETCHER_PORT, FETCHER_PROTOCOL } from "../../fetcher/src/protocol";

export const CONTAINER_READY_TIMEOUT_MS = 20_000;
const HEALTH_POLL_MS = 250;
const HEALTH_REQUEST_TIMEOUT_MS = 1000;
export const RENDERER_INACTIVITY_TIMEOUT_MS = 90_000;

export interface RendererContainer {
  getTcpPort: (port: number) => {
    fetch: (request: Request) => Promise<Response>;
  };
  monitor: () => Promise<void>;
  readonly running: boolean;
  setInactivityTimeout: (durationMs: number) => Promise<void>;
  start: (options: { enableInternet: boolean }) => void;
}

export interface RendererState {
  blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>;
  readonly container?: RendererContainer;
}

/**
 * What an instance answers when it can't take the request now, and the
 * Worker tries the next one. Not a 5xx: Cloudflare reports every 5xx a
 * Durable Object answers as an error, and a busy instance is routine.
 */
export const INSTANCE_BUSY_STATUS = 429;

export const rendererUnavailable = (message: string): Response =>
  Response.json(
    { error: "unavailable", message },
    { status: INSTANCE_BUSY_STATUS }
  );

/** The container's busy answer (CONTAINER_BUSY_STATUS), as INSTANCE_BUSY_STATUS. */
const asInstanceAnswer = (response: Response): Response =>
  response.status === CONTAINER_BUSY_STATUS
    ? new Response(response.body, {
        headers: response.headers,
        status: INSTANCE_BUSY_STATUS,
      })
    : response;

export class MediaRenderer {
  protected readonly enableInternet: boolean = false;
  protected readonly port: number = RENDERER_PORT;
  protected readonly protocol: number = RENDERER_PROTOCOL;
  private readonly state: RendererState;
  private ready: Fiber.Fiber<void, Cause.UnknownError> | undefined;

  constructor(state: DurableObjectState | RendererState, _env?: unknown) {
    this.state = state as RendererState;
    const container = this.state.container;
    // The inactivity timeout does not survive a Durable Object restart.
    if (container?.running) {
      Effect.runFork(
        Effect.ignore(
          Effect.tryPromise(() =>
            this.state.blockConcurrencyWhile(() =>
              container.setInactivityTimeout(RENDERER_INACTIVITY_TIMEOUT_MS)
            )
          )
        )
      );
    }
  }

  fetch(request: Request): Promise<Response> {
    return Effect.runPromise(
      Effect.suspend(() => {
        const container = this.state.container;
        if (!container) {
          return Effect.succeed(rendererUnavailable("container_missing"));
        }
        const ready = this.ensureReady(container);
        return Fiber.join(ready).pipe(
          Effect.matchEffect({
            onFailure: ({ cause }) =>
              Effect.succeed(
                rendererUnavailable(
                  cause instanceof Error
                    ? cause.message
                    : "container_start_failed"
                )
              ),
            onSuccess: () =>
              Effect.tryPromise(() => {
                const url = new URL(request.url);
                const forwarded = new Request(
                  `http://container${url.pathname}${url.search}`,
                  request
                );
                return container.getTcpPort(this.port).fetch(forwarded);
              }).pipe(
                Effect.match({
                  onSuccess: asInstanceAnswer,
                  onFailure: ({ cause }) => {
                    if (this.ready === ready) {
                      this.ready = undefined;
                    }
                    return rendererUnavailable(
                      cause instanceof Error
                        ? cause.message
                        : "container_request_failed"
                    );
                  },
                })
              ),
          })
        );
      }),
      { signal: request.signal }
    );
  }

  // Startup belongs to the instance. Cancelling one request stops its wait
  // while concurrent callers can still use the same health probe.
  private ensureReady(container: RendererContainer) {
    if (container.running && this.ready) {
      return this.ready;
    }
    const start = !container.running;
    const ready = Effect.runFork(this.start(container, start));
    this.ready = ready;
    const reset = () => {
      if (this.ready === ready) {
        this.ready = undefined;
      }
    };
    ready.addObserver((exit) => {
      if (Exit.isFailure(exit)) {
        reset();
      }
    });
    if (start && container.running) {
      Effect.runFork(
        Effect.tryPromise(() => container.monitor()).pipe(
          Effect.ignore,
          Effect.ensuring(Effect.sync(reset))
        )
      );
    }
    return ready;
  }

  private start(container: RendererContainer, start: boolean) {
    const { enableInternet, port, protocol } = this;
    return Effect.gen(function* () {
      if (start) {
        yield* Effect.try(() => container.start({ enableInternet }));
      }
      yield* Effect.tryPromise(() =>
        container.setInactivityTimeout(RENDERER_INACTIVITY_TIMEOUT_MS)
      );
      const tcp = yield* Effect.try(() => container.getTcpPort(port));
      const healthy = Effect.gen(function* () {
        const response = yield* Effect.tryPromise((signal) =>
          tcp.fetch(new Request("http://container/health", { signal }))
        );
        const health = yield* Effect.tryPromise(() =>
          response.json<{ protocol?: unknown } | null>()
        );
        return response.ok && health?.protocol === protocol;
      }).pipe(
        Effect.timeout(HEALTH_REQUEST_TIMEOUT_MS),
        Effect.orElseSucceed(() => false)
      );
      yield* healthy.pipe(
        Effect.repeat({
          schedule: Schedule.spaced(HEALTH_POLL_MS),
          until: (ok) => ok,
        }),
        Effect.timeoutOrElse({
          duration: CONTAINER_READY_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(
              new Cause.UnknownError(new Error("container_not_ready"))
            ),
        })
      );
    });
  }
}

export class LinkFetcher extends MediaRenderer {
  protected override readonly enableInternet = true;
  protected override readonly port = FETCHER_PORT;
  protected override readonly protocol = FETCHER_PROTOCOL;
}
