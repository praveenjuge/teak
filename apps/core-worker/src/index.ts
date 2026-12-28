// Before every other import: see the module.
import "./startup/quietDefinitions";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { backendEdge, backendInbound, runCrons } from "./backend";
import { storeObject } from "./backend/background/core";
import type { Env as BackendEnv } from "./backend/env";
import { fromPromise, runEntryPoint } from "./boundary/entry";
import { gatedEnv } from "./deletionGate";
import {
  handleApiProxyRequest,
  IN_WORKER_BACKEND_ORIGIN,
  upstreamPathFor,
} from "./edge/apiProxy";
import {
  applyEdgeRateLimit,
  type EdgeRateLimitEnv,
} from "./edge/edgeRateLimit";
import { emailDelivery, emailDeps } from "./email";
import type { Deps, InboundEmailEnv } from "./email/types";
import { serveFiles } from "./files/serve";
import { handleQueueBatch } from "./queues";
import { timedRequest } from "./requestTiming";
import type { Bindings } from "./services";
import type { TeakConfig } from "./services/config";
import { takeIsolateStart } from "./startup/isolate";
import { restoreStackTraces } from "./startup/quietDefinitions";
import { isServerFault, reportServerErrorResponse } from "./telemetry";
import type { BackgroundEnv } from "./workflows/runtime";

export { UserVault } from "./backend";
export { FileReads } from "./files/fileReads";
export { LinkFetcher, MediaRenderer } from "./media/mediaRenderer";
export { ObjectDeletionGate } from "./objectDeletionGate";
export { CoreOps } from "./ops/entrypoint";
export {
  ClusterDurableQueue,
  ClusterEntity,
  ClusterSingleton,
  ClusterWorkflow,
} from "./retiredCluster";
export {
  CardProcessingWorkflow,
  ExportWorkflow,
  ImportWorkflow,
} from "./workflows/entrypoints";

export type CoreEnv = BackgroundEnv & EdgeRateLimitEnv & InboundEmailEnv;
export type Env = CoreEnv & BackendEnv;

const serve = Effect.fnUntraced(function* (
  request: Request,
  bindings: CoreEnv,
  ctx: ExecutionContext
) {
  const url = new URL(request.url);

  const apiResponse = yield* fromPromise(() =>
    handleApiProxyRequest(request, bindings, ctx, {
      cache: caches.default,
      rateLimit: (apiRequest, authorize) =>
        applyEdgeRateLimit(apiRequest, bindings, authorize),
    })
  );
  if (apiResponse) {
    return apiResponse;
  }
  if (bindings.API_PUBLIC_HOST && url.hostname === bindings.API_PUBLIC_HOST) {
    return yield* Effect.promise(() =>
      // biome-ignore lint/plugin/no-promise-code: Workers must pass the original request through to the public host origin.
      fetch(request)
    );
  }
  return yield* serveFiles(request, bindings, url, ctx);
});

/**
 * The web app's server renders (apps/web `BACKEND`): a page's `/v1`
 * reads go straight to the backend in this Worker, which checks the
 * visitor's session token as it checks any other. The public edge's work
 * (body limits, the documents cache, security headers for browsers) is for
 * the internet; only teak-frontend reaches this entrypoint. Anything else it is
 * sent goes through the public path as before.
 */
export class WebReads extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const upstreamPath = upstreamPathFor(url.pathname);
    if (
      (method === "GET" || method === "HEAD") &&
      upstreamPath?.startsWith("/v1/")
    ) {
      const { ctx, env } = this;
      const backend = backendEdge(env, ctx);
      const target = `${IN_WORKER_BACKEND_ORIGIN}${upstreamPath}${url.search}`;
      const coldStart = takeIsolateStart();
      return runEntryPoint(
        { ctx, env },
        timedRequest(
          { coldStart, ctx, env, request },
          Effect.gen(function* () {
            const response = yield* fromPromise(() =>
              backend.fetch(
                new Request(target, { headers: request.headers, method })
              )
            );
            if (isServerFault(request, response)) {
              yield* fromPromise(() =>
                reportServerErrorResponse(env, ctx, request, response)
              );
            }
            return response;
          })
        ).pipe(
          Effect.annotateLogs({
            "http.method": method,
            "http.path": url.pathname,
          })
        )
      );
    }
    return coreWorker.fetch(
      request as Parameters<typeof coreWorker.fetch>[0],
      this.env,
      this.ctx
    );
  }
}

// Each handler is one Effect boundary (`runEntryPoint`): it runs one Effect
// with the invocation's binding services and observability, reports a
// failure or defect once, and rejects with the original error so Workers
// logs it and retries what it retries (a queue batch).
const coreWorker = {
  fetch: (request, env, ctx) => {
    const coldStart = takeIsolateStart();
    return runEntryPoint(
      { ctx, env },
      timedRequest(
        { coldStart, ctx, env, request },
        Effect.gen(function* () {
          const response = yield* serve(
            request,
            { ...env, BACKEND: backendEdge(env, ctx) },
            ctx
          );
          if (isServerFault(request, response)) {
            yield* fromPromise(() =>
              reportServerErrorResponse(env, ctx, request, response)
            );
          }
          return response;
        })
      ).pipe(
        Effect.annotateLogs({
          "http.method": request.method.toUpperCase(),
          "http.path": new URL(request.url).pathname,
        })
      )
    );
  },
  queue: (batch, env, ctx) =>
    runEntryPoint(
      { ctx, env },
      Effect.suspend(
        (): Effect.Effect<void, never, Bindings | TeakConfig> =>
          handleQueueBatch(batch, gatedEnv(env), ctx)
      ).pipe(
        Effect.annotateLogs({ queue: batch.queue }),
        Effect.withSpan("queue")
      )
    ),
  scheduled: (controller, env, ctx) =>
    runEntryPoint(
      { ctx, env },
      runCrons(env, controller.scheduledTime, ctx).pipe(
        Effect.annotateLogs({ cron: controller.cron }),
        Effect.withSpan("scheduled")
      )
    ),
  email: (message, env, ctx) => {
    const store: Deps["putObject"] = (key, body, contentType) =>
      storeObject(env, { body, contentType, key }).pipe(
        Effect.asVoid,
        Effect.mapError((failed) => failed.cause)
      );
    return runEntryPoint(
      { ctx, env },
      emailDelivery(
        message,
        {
          INBOUND_EMAIL_DOMAIN: env.INBOUND_EMAIL_DOMAIN,
          MAX_BODY_BYTES: env.MAX_BODY_BYTES,
          BACKEND_INBOUND: backendInbound(env),
        },
        emailDeps(store)
      )
    );
  },
} satisfies ExportedHandler<Env>;

// Every module has loaded: stacks again (src/startup/quietDefinitions.ts).
restoreStackTraces();

export default coreWorker;
