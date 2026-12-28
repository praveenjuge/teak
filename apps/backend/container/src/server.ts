import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Clock, Config, Duration, Effect, Logger, Ref } from "effect";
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

// Zero, negative or unreadable scales count as 1.
const settings = Config.all({
  port: Config.Port("PORT").pipe(Config.withDefault(RENDERER_PORT)),
  timeoutScale: Config.Finite("RENDERER_TIMEOUT_SCALE").pipe(
    Config.map((scale) => (scale > 0 ? scale : 1)),
    Config.orElse(() => Config.succeed(1))
  ),
  workDir: Config.String("WORK_DIR").pipe(Config.withDefault("/work")),
});
type Settings = Config.Success<typeof settings>;

type Job = (ctx: JobContext) => Effect.Effect<JobResult, JobError>;
interface Route {
  prepare: (query: URLSearchParams) => Effect.Effect<Job, JobError>;
  shared: boolean;
  wallClockMs: number;
}

const prepared =
  <P>(
    parse: (query: URLSearchParams) => Effect.Effect<P, JobError>,
    run: (ctx: JobContext, params: P) => ReturnType<Job>
  ): Route["prepare"] =>
  (query) =>
    Effect.map(
      parse(query),
      (params): Job =>
        (ctx) =>
          run(ctx, params)
    );

const PREPARE: Record<RendererJob, Route["prepare"]> = {
  animationPalette: prepared(animationParams, animationPaletteJob),
  audio: prepared(audioParams, audioJob),
  pdfPage: prepared(pdfPageParams, pdfPageJob),
  pdfText: prepared(pdfTextParams, pdfTextJob),
  probe: () => Effect.succeed(probeJob),
  svg: prepared(svgParams, svgJob),
  video: prepared(videoParams, videoJob),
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

/** One job at a time, but for the shared ones, which may overlap. */
const busy = Ref.makeUnsafe(false);

/** Holds the instance until the request's scope closes. */
const claimInstance = Effect.acquireRelease(
  Ref.modify(busy, (taken) => [taken, true]).pipe(
    Effect.flatMap((taken) =>
      taken
        ? new JobError("busy", "Another job is running on this instance")
        : Effect.void
    )
  ),
  () => Ref.set(busy, false)
);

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
  const deadline = (yield* Clock.currentTimeMillis) + SPOOL_TIMEOUT_MS;
  let total = 0;
  while (true) {
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (remaining <= 0) {
      return yield* timedOut();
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
      return yield* tooLarge();
    }
    yield* Effect.uninterruptible(Effect.promise(() => file.writeFile(value)));
  }
}, Effect.scoped);

const runJob = Effect.fn("runJob")(function* (
  request: Request,
  route: Route,
  job: Job,
  { timeoutScale, workDir }: Settings
) {
  const dir = join(workDir, randomUUID());
  yield* Effect.acquireRelease(
    Effect.promise(() => mkdir(dir, { recursive: true, mode: 0o700 })),
    () => Effect.promise(() => rm(dir, { recursive: true, force: true }))
  );
  const input = join(dir, "input");
  yield* spool(request, input);
  const deadlineEpochMs =
    (yield* Clock.currentTimeMillis) + route.wallClockMs * timeoutScale;
  return jobResponse(yield* job({ dir, input, deadlineEpochMs }));
}, Effect.scoped);

const handle = Effect.fn("handle")(function* (
  request: Request,
  server: Bun.Server<undefined>,
  config: Settings
) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return Response.json({
      ok: true,
      protocol: RENDERER_PROTOCOL,
      busy: yield* Ref.get(busy),
    });
  }
  const route = ROUTES.get(url.pathname);
  if (!(route && request.method === "POST")) {
    return yield* new JobError("not_found", "Not found");
  }
  const job = yield* route.prepare(url.searchParams);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (route.shared) {
    if (declared > RENDERER_MAX_INPUT_BYTES) {
      return yield* tooLarge();
    }
    server.timeout(request, 0);
    return yield* runJob(request, route, job, config);
  }
  yield* claimInstance;
  if (declared > RENDERER_MAX_INPUT_BYTES) {
    return yield* tooLarge();
  }
  server.timeout(request, 0);
  return yield* runJob(request, route, job, config);
}, Effect.scoped);

const logger = Logger.layer([Logger.consoleJson]);

const main = Effect.gen(function* () {
  const config = yield* settings;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const server = Bun.serve<undefined>({
    port: config.port,
    // The spool enforces the real cap; this only stops Bun refusing first.
    maxRequestBodySize: RENDERER_MAX_INPUT_BYTES * 2,
    fetch: (request, server) =>
      run(
        handle(request, server, config).pipe(
          Effect.catch((error) => Effect.succeed(errorResponse(error))),
          Effect.catchCause((cause) =>
            Effect.logError("renderer job failed", cause).pipe(
              Effect.as(
                errorResponse(
                  new JobError(
                    "internal",
                    "The renderer hit an unexpected error"
                  )
                )
              )
            )
          )
        ),
        { signal: request.signal }
      ),
  });
  yield* Effect.logInfo(`renderer listening on ${server.port}`);
});

Effect.runSync(main.pipe(Effect.provide(logger)));
