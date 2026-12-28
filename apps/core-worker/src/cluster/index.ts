import * as CloudflareCluster from "@effect/platform-cloudflare/CloudflareCluster";
import * as CloudflareDurableObjects from "@effect/platform-cloudflare/CloudflareDurableObjects";
import { Effect, Layer, ManagedRuntime } from "effect";
import type { Env } from "../backend/env";
import { type BindingsEnv, bindingsLayer } from "../services";
import type { BackgroundEnv } from "../workflows/runtime";
import {
  AiBackfillLane,
  AiBackfillWorkflow,
  aiBackfillLayer,
  ClusterWorkerEnv,
} from "./aiBackfill";
import { CLUSTER_CRONS, ClusterCronEnv, clusterCronsLayer } from "./crons";

export { CLUSTER_CRONS } from "./crons";

// Effect Cluster on Durable Objects (@effect/platform-cloudflare, a pilot):
// the four cluster classes the Worker re-exports (src/index.ts) hold its
// entities, workflows, durable queues and singletons, each object's SQLite
// the record. The Cron Trigger wakes each `ClusterCron`'s seed singleton
// (`wakeClusterCrons`); after that every run schedules the next with the
// object's alarm.

export type ClusterEnv = Env &
  BindingsEnv &
  BackgroundEnv & {
    CLUSTER_ENTITY: DurableObjectNamespace;
    CLUSTER_QUEUE: DurableObjectNamespace;
    CLUSTER_SINGLETON: DurableObjectNamespace;
    CLUSTER_WORKFLOW: DurableObjectNamespace;
  };

const ENTITIES = [AiBackfillLane] as const;

export const clusterLayer = (env: ClusterEnv) =>
  Layer.mergeAll(clusterCronsLayer(), aiBackfillLayer).pipe(
    Layer.provide(Layer.succeed(ClusterWorkerEnv, env)),
    Layer.provide(Layer.succeed(ClusterCronEnv, env)),
    Layer.provideMerge(
      CloudflareCluster.layer({
        entities: ENTITIES,
        entityNamespace: env.CLUSTER_ENTITY,
        workflowNamespace: env.CLUSTER_WORKFLOW,
        queueNamespace: env.CLUSTER_QUEUE,
        singletonNamespace: env.CLUSTER_SINGLETON,
      })
    ),
    Layer.provide(bindingsLayer(env))
  );

type ClusterLayer = ReturnType<typeof clusterLayer>;
type ClusterRuntime = ManagedRuntime.ManagedRuntime<
  Layer.Success<ClusterLayer>,
  Layer.Error<ClusterLayer>
>;
let application: ClusterRuntime | undefined;
const built = () => application;

export const initializeCluster = CloudflareDurableObjects.setInitializer(
  (env: ClusterEnv) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const current = built();
        if (current) {
          return yield* current.contextEffect;
        }
        const runtime = ManagedRuntime.make(clusterLayer(env));
        const context = yield* runtime.contextEffect.pipe(
          Effect.onError(() => runtime.disposeEffect)
        );
        const kept = built();
        if (!kept) {
          application = runtime;
          return context;
        }
        yield* runtime.disposeEffect;
        return yield* kept.contextEffect;
      })
    )
);

interface SingletonStub {
  wake: () => Promise<{ _tag: string; message?: string }>;
}

export const wakeClusterCrons = (env: ClusterEnv) =>
  Effect.forEach(
    CLUSTER_CRONS,
    (name) =>
      Effect.tryPromise(() =>
        (
          env.CLUSTER_SINGLETON.getByName(
            `Singleton/${CloudflareCluster.clusterCronSingletonName(name)}`
          ) as unknown as SingletonStub
        ).wake()
      ).pipe(
        Effect.flatMap((woke) =>
          woke._tag === "Failure"
            ? Effect.logError("[cluster] cron singleton failed").pipe(
                Effect.annotateLogs({ cron: name, error: woke.message ?? "" })
              )
            : Effect.void
        ),
        Effect.catchCause((cause) =>
          Effect.logError("[cluster] cron singleton unreachable", cause).pipe(
            Effect.annotateLogs({ cron: name })
          )
        ),
        Effect.withSpan("cluster wake", { attributes: { cron: name } })
      ),
    { discard: true }
  );

export const startAiBackfill = (
  env: ClusterEnv,
  vault: string,
  cards: readonly { attempt: number; cardId: string; rev: number }[]
): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => initializeCluster(env));
      const runtime = built();
      if (!runtime) {
        return yield* Effect.die(new Error("cluster_not_initialized"));
      }
      yield* Effect.promise(() =>
        runtime.runPromise(
          Effect.forEach(
            cards,
            (card) =>
              AiBackfillWorkflow.execute({ ...card, vault }, { discard: true }),
            { concurrency: 10, discard: true }
          )
        )
      );
    })
  );
