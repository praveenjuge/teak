import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { errorResponse, JobError } from "../../container/src/errors";
import { svgJob } from "../../container/src/jobs/svg";
import { jobResponse } from "../../container/src/manifest";
import { svgParams } from "../../container/src/params";
import { RENDERER_JOBS } from "../../container/src/protocol";
import { fakeRendererPool, type RendererCall } from "./testsupport";

const jobDir = Effect.acquireRelease(
  Effect.sync(() => join(tmpdir(), `teak-svg-${randomUUID()}`)).pipe(
    Effect.tap((dir) => Effect.promise(() => mkdir(dir, { recursive: true })))
  ),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true }))
);

const drawSvg = Effect.fn("localRenderer.drawSvg")(function* (
  request: Request
) {
  const url = new URL(request.url);
  const bytes = new Uint8Array(
    yield* Effect.promise(() => request.arrayBuffer())
  );
  const dir = yield* jobDir;
  const input = join(dir, "input");
  yield* Effect.promise(() => writeFile(input, bytes));
  const response = yield* svgParams(url.searchParams).pipe(
    Effect.flatMap((params) =>
      svgJob({ deadlineEpochMs: Date.now() + 15_000, dir, input }, params)
    ),
    Effect.map(jobResponse),
    Effect.catch((error) => Effect.succeed(errorResponse(error)))
  );
  return {
    call: { bytes: bytes.byteLength, path: `${url.pathname}${url.search}` },
    response,
  };
}, Effect.scoped);

/**
 * A renderer pool whose SVG jobs run the media renderer's own `svgJob` in
 * this process (resvg needs no system tools). Any other job asks `other`.
 */
export const localRendererPool = (
  other: (call: RendererCall) => Response | Promise<Response> = () =>
    errorResponse(new JobError("not_found", "Not found"))
) => {
  const pool = fakeRendererPool(other);
  const namespace = {
    get: (instance: string) => ({
      fetch: (request: Request) =>
        new URL(request.url).pathname === RENDERER_JOBS.svg.path
          ? Effect.runPromise(
              drawSvg(request).pipe(
                Effect.map(({ call, response }) => {
                  pool.calls.push({ ...call, instance });
                  return response;
                })
              )
            )
          : pool.namespace.get(instance as never).fetch(request),
    }),
    idFromName: (name: string) => name,
  };
  return {
    calls: pool.calls,
    namespace: namespace as unknown as DurableObjectNamespace,
  };
};
