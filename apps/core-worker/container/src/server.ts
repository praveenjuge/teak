import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Cause, Duration, Effect } from "effect";
import { errorResponse, JobError, timedOut, tooLarge } from "./errors";
import { audioJob } from "./jobs/audio";
import type { JobContext } from "./jobs/context";
import { pdfPageJob, pdfTextJob } from "./jobs/pdf";
import { probeJob } from "./jobs/probe";
import { svgJob } from "./jobs/svg";
import { animationPaletteJob, videoJob } from "./jobs/video";
import { type JobResult, jobResponse } from "./manifest";
import {
  animationParams,
  audioParams,
  pdfPageParams,
  pdfTextParams,
  svgParams,
  videoParams,
} from "./params";
import {
  RENDERER_JOBS,
  RENDERER_MAX_INPUT_BYTES,
  RENDERER_PORT,
  RENDERER_PROTOCOL,
  type RendererJob,
  SHARED_RENDERER_JOBS,
} from "./protocol";

const SPOOL_TIMEOUT_MS = 120_000;

const PORT = Number(process.env.PORT ?? RENDERER_PORT);
const WORK_DIR = process.env.WORK_DIR ?? "/work";

function timeoutScale(raw: string | undefined): number {
  const value = Number(raw ?? 1);
  return Number.isFinite(value) && value > 0 ? value : 1;
}
const TIMEOUT_SCALE = timeoutScale(process.env.RENDERER_TIMEOUT_SCALE);

type Job = (ctx: JobContext) => Effect.Effect<JobResult, JobError>;
interface Route {
  prepare: (query: URLSearchParams) => Job;
  shared: boolean;
  wallClockMs: number;
}

const PREPARE: Record<RendererJob, Route["prepare"]> = {
  animationPalette: (query) => {
    const params = animationParams(query);
    return (ctx) => animationPaletteJob(ctx, params);
  },
  audio: (query) => {
    const params = audioParams(query);
    return (ctx) => audioJob(ctx, params);
  },
  pdfPage: (query) => {
    const params = pdfPageParams(query);
    return (ctx) => pdfPageJob(ctx, params);
  },
  pdfText: (query) => {
    const params = pdfTextParams(query);
    return (ctx) => pdfTextJob(ctx, params);
  },
  probe: () => probeJob,
  svg: (query) => {
    const params = svgParams(query);
    return (ctx) => svgJob(ctx, params);
  },
  video: (query) => {
    const params = videoParams(query);
    return (ctx) => videoJob(ctx, params);
  },
};

const ROUTES = new Map<string, Route>(
  (Object.keys(RENDERER_JOBS) as RendererJob[]).map((job) => [
    RENDERER_JOBS[job].path,
    {
      prepare: PREPARE[job],
      shared: SHARED_RENDERER_JOBS.has(job),
      wallClockMs: RENDERER_JOBS[job].wallClockMs,
    },
  ])
);

let busy = false;

const spool = Effect.fn("spool")(function* (request: Request, path: string) {
  const file = yield* Effect.acquireRelease(
    Effect.promise(() => open(path, "wx", 0o600)),
    (handle) => Effect.promise(() => handle.close())
  );
  const body = request.body;
  if (!body) {
    return;
  }
  const reader = yield* Effect.acquireRelease(
    Effect.sync(() => body.getReader()),
    (r, exit) =>
      Effect.gen(function* () {
        if (exit._tag === "Failure") {
          yield* Effect.ignore(Effect.tryPromise(() => r.cancel()));
        }
        r.releaseLock();
      })
  );
  const deadline = Date.now() + SPOOL_TIMEOUT_MS;
  let total = 0;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return yield* Effect.fail(timedOut());
    }
    const { done, value } = yield* Effect.promise(() => reader.read()).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(remaining),
        orElse: () => Effect.fail(timedOut()),
      })
    );
    if (done) {
      return;
    }
    total += value.byteLength;
    if (total > RENDERER_MAX_INPUT_BYTES) {
      return yield* Effect.fail(tooLarge());
    }
    yield* Effect.uninterruptible(Effect.promise(() => file.writeFile(value)));
  }
}, Effect.scoped);

const runJob = Effect.fn("runJob")(function* (
  request: Request,
  route: Route,
  job: Job
) {
  const dir = join(WORK_DIR, randomUUID());
  yield* Effect.acquireRelease(
    Effect.promise(() => mkdir(dir, { recursive: true, mode: 0o700 })),
    () => Effect.promise(() => rm(dir, { recursive: true, force: true }))
  );
  const input = join(dir, "input");
  yield* spool(request, input);
  const deadlineEpochMs = Date.now() + route.wallClockMs * TIMEOUT_SCALE;
  return jobResponse(yield* job({ dir, input, deadlineEpochMs }));
}, Effect.scoped);

const handle = Effect.fn("handle")(function* (
  request: Request,
  server: Bun.Server<undefined>
) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return Response.json({ ok: true, protocol: RENDERER_PROTOCOL, busy });
  }
  const route = ROUTES.get(url.pathname);
  if (!(route && request.method === "POST")) {
    return yield* Effect.fail(new JobError("not_found", "Not found"));
  }
  const job = yield* Effect.try(() => route.prepare(url.searchParams)).pipe(
    Effect.catch(({ cause }) =>
      cause instanceof JobError ? Effect.fail(cause) : Effect.die(cause)
    )
  );
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (route.shared) {
    if (declared > RENDERER_MAX_INPUT_BYTES) {
      return yield* Effect.fail(tooLarge());
    }
    server.timeout(request, 0);
    return yield* runJob(request, route, job);
  }
  if (busy) {
    return yield* Effect.fail(
      new JobError("busy", "Another job is running on this instance")
    );
  }
  if (declared > RENDERER_MAX_INPUT_BYTES) {
    return yield* Effect.fail(tooLarge());
  }
  server.timeout(request, 0);
  busy = true;
  return yield* runJob(request, route, job).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        busy = false;
      })
    )
  );
});

const server = Bun.serve<undefined>({
  port: PORT,
  // The spool enforces the real cap; this only stops Bun refusing first.
  maxRequestBodySize: RENDERER_MAX_INPUT_BYTES * 2,
  fetch: (request, server) =>
    Effect.runPromise(
      handle(request, server).pipe(
        Effect.catch((error) => Effect.succeed(errorResponse(error))),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            console.error("renderer job failed", Cause.squash(cause));
            return errorResponse(
              new JobError("internal", "The renderer hit an unexpected error")
            );
          })
        )
      ),
      { signal: request.signal }
    ),
});

console.log(`renderer listening on ${server.port}`);
