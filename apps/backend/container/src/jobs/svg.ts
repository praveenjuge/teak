import wasmPath from "@resvg/resvg-wasm/index_bg.wasm" with { type: "file" };
import { Effect, Semaphore } from "effect";
import { tooLarge } from "../errors";
import type { SvgParams } from "../params";
import { drawFailed, drawSvg, type ResvgModule } from "../svgDraw";
import type { JobContext } from "./context";

/**
 * Must equal MAX_SVG_SOURCE_BYTES in the Worker (checked in pngPixels.test.ts):
 * the image builds from container/ alone, so it can't import it.
 */
export const MAX_SVG_SOURCE_BYTES = 10 * 1024 * 1024;

// resvg loads once per process, under a lock: SVG jobs run side by side, and
// a second initWasm throws. A failed load is retried by the next job.
let loaded: ResvgModule | undefined;
const loadLock = Semaphore.makeUnsafe(1);
const resvg = Effect.suspend(() =>
  loaded
    ? Effect.succeed(loaded)
    : Effect.gen(function* () {
        if (loaded) {
          return loaded;
        }
        const module = yield* Effect.tryPromise(
          () => import("@resvg/resvg-wasm")
        );
        const bytes = yield* Effect.tryPromise(() =>
          Bun.file(String(wasmPath)).arrayBuffer()
        );
        yield* Effect.tryPromise(() => module.initWasm(bytes));
        loaded = module;
        return module;
      }).pipe(loadLock.withPermits(1))
).pipe(Effect.mapError(() => drawFailed()));

/** The renderer's SVG job: the spooled input, drawn with `drawSvg`. */
export const svgJob = Effect.fn("svgJob")(function* (
  ctx: JobContext,
  params: SvgParams
) {
  const file = Bun.file(ctx.input);
  if (file.size > MAX_SVG_SOURCE_BYTES) {
    return yield* Effect.fail(tooLarge());
  }
  const svgText = yield* Effect.tryPromise({
    try: () => file.text(),
    catch: () => drawFailed(),
  });
  const { Resvg } = yield* resvg;
  return yield* drawSvg(Resvg, svgText, params);
});
