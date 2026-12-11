import { Context, Effect, Layer } from "effect";
import {
  type ContainerError,
  type ContainerPool,
  containerPoolSize,
  type PoolRequest,
  poolPost,
} from "../media/containerPool";

export interface ContainersEnv {
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
  MEDIA_RENDERER?: DurableObjectNamespace;
  MEDIA_RENDERER_INSTANCES?: string;
}

/** The Worker's two Containers: the media renderer and the link fetcher. */
export type ContainerHost = ContainerPool["host"];

export interface ContainersShape {
  /**
   * Posts to the host's instances in turn until one isn't busy (`poolPost`),
   * failing with `RendererUnavailable` when none answers.
   */
  readonly post: (
    host: ContainerHost,
    request: PoolRequest
  ) => Effect.Effect<Response, ContainerError>;
  /**
   * `GET path` on the host's first instance, or `undefined` when the binding
   * is missing or the request failed. For health checks.
   */
  readonly probe: (
    host: ContainerHost,
    path: string,
    timeoutMs: number
  ) => Effect.Effect<Response | undefined>;
}

const poolsFor = (
  env: ContainersEnv
): Record<ContainerHost, ContainerPool> => ({
  fetcher: {
    host: "fetcher",
    namespace: env.LINK_FETCHER,
    reasonPrefix: "fetcher_",
    size: containerPoolSize(env.LINK_FETCHER_INSTANCES),
  },
  renderer: {
    host: "renderer",
    namespace: env.MEDIA_RENDERER,
    reasonPrefix: "",
    size: containerPoolSize(env.MEDIA_RENDERER_INSTANCES),
  },
});

/**
 * The Containers (`MEDIA_RENDERER`, `LINK_FETCHER`) as one Effect service:
 * each host is a pool of `*_INSTANCES` Durable Objects that take one job at
 * a time. `random` picks the first instance tried.
 */
export class Containers extends Context.Service<Containers, ContainersShape>()(
  "teak/Containers"
) {
  static readonly make = (
    env: ContainersEnv,
    random: () => number = Math.random
  ): ContainersShape => {
    const pools = poolsFor(env);
    return {
      post: (host, request) =>
        poolPost(pools[host], request, random).pipe(
          Effect.withSpan(`Containers.${host}`, {
            attributes: { "container.path": request.path },
          })
        ),
      probe: (host, path, timeoutMs) => {
        const { namespace } = pools[host];
        if (!namespace) {
          return Effect.succeed(undefined);
        }
        return Effect.tryPromise(() =>
          namespace.get(namespace.idFromName(`${host}-0`)).fetch(
            new Request(`http://${host}${path}`, {
              signal: AbortSignal.timeout(timeoutMs),
            })
          )
        ).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.withSpan(`Containers.${host}.probe`, {
            attributes: { "container.path": path },
          })
        );
      },
    };
  };

  /** Built per request, from that request's `env`. */
  static readonly layer = (
    env: ContainersEnv,
    random: () => number = Math.random
  ) => Layer.succeed(Containers, Containers.make(env, random));
}
