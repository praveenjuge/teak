import { Context, Effect, Layer } from "effect";
import {
  type ContainerError,
  type ContainerPool,
  containerInstanceOrder,
  containerPoolSize,
  type PoolRequest,
  poolPost,
  warmStart,
} from "../media/containerPool";

export interface ContainersEnv {
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
  MEDIA_RENDERER?: DurableObjectNamespace;
  MEDIA_RENDERER_INSTANCES?: string;
}

export type ContainerHost = ContainerPool["host"];

export interface ContainersShape {
  readonly post: (
    host: ContainerHost,
    request: PoolRequest
  ) => Effect.Effect<Response, ContainerError>;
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

export class Containers extends Context.Service<Containers, ContainersShape>()(
  "teak/Containers"
) {
  static readonly make = (
    env: ContainersEnv,
    random?: Effect.Effect<number>
  ): ContainersShape => {
    const pools = poolsFor(env);
    // Callers go to the instance that's already awake; a busy one, such as a
    // renderer with a job, passes them on.
    const startAt = (host: ContainerHost) =>
      random ?? warmStart(pools[host].size);
    const postTo = (host: ContainerHost, request: PoolRequest) =>
      poolPost(pools[host], request, startAt(host));
    return {
      post: (host, request) =>
        postTo(host, request).pipe(
          Effect.withSpan(`Containers.${host}`, {
            attributes: { "container.path": request.path },
          })
        ),
      probe: (host, path, timeoutMs) => {
        const { namespace, size } = pools[host];
        if (!namespace) {
          return Effect.succeed(undefined);
        }
        return startAt(host).pipe(
          Effect.flatMap((start) =>
            Effect.tryPromise(() => {
              const [name = `${host}-0`] = containerInstanceOrder(
                size,
                start,
                host
              );
              return namespace.get(namespace.idFromName(name)).fetch(
                new Request(`http://${host}${path}`, {
                  signal: AbortSignal.timeout(timeoutMs),
                })
              );
            })
          ),
          Effect.orElseSucceed(() => undefined),
          Effect.withSpan(`Containers.${host}.probe`, {
            attributes: { "container.path": path },
          })
        );
      },
    };
  };

  static readonly layer = (
    env: ContainersEnv,
    random?: Effect.Effect<number>
  ) => Layer.succeed(Containers, Containers.make(env, random));
}
