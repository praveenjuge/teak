import { Context, Effect, Layer, Random } from "effect";
import {
  type ContainerError,
  type ContainerPool,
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
    // The renderer takes one job at a time, so its callers spread out; the
    // fetcher takes several, so they share the instance that's already awake.
    const postTo = (host: ContainerHost, request: PoolRequest) =>
      host === "fetcher"
        ? poolPost(
            pools.fetcher,
            request,
            random ?? warmStart(pools.fetcher.size)
          )
        : poolPost(pools.renderer, request, random ?? Random.next);
    return {
      post: (host, request) =>
        postTo(host, request).pipe(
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

  static readonly layer = (
    env: ContainersEnv,
    random?: Effect.Effect<number>
  ) => Layer.succeed(Containers, Containers.make(env, random));
}
