import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { Effect } from "effect";
import { errorResponse } from "../container/src/errors";
import { encodeManifest } from "../container/src/manifest";
import { svgParams } from "../container/src/params";
import { RENDERER_JOBS } from "../container/src/protocol";
import { drawSvg, type ResvgModule } from "../container/src/svgDraw";
import { rendererUnavailable } from "../src/media/mediaRenderer";

// The media renderer Container on the local stacks without Docker. It
// answers like the missing Container (busy, `container_missing`) except for
// `/svg`, which it draws here with the Container's own `drawSvg`, so SVG
// cards keep their tiles and palettes in local dev. Dev only: the deployed
// backend never loads this WASM.

let loaded: ResvgModule | undefined;

const resvg = Effect.suspend(() =>
  loaded
    ? Effect.succeed(loaded)
    : Effect.gen(function* () {
        const module = yield* Effect.tryPromise(
          () => import("@resvg/resvg-wasm")
        );
        yield* Effect.tryPromise(() =>
          module.initWasm(resvgWasm as unknown as WebAssembly.Module)
        );
        loaded = module;
        return module;
      })
);

const drawRequest = Effect.fn("fakeMediaRenderer.svg")(function* (
  request: Request
) {
  const url = new URL(request.url);
  const svgText = yield* Effect.tryPromise(() => request.text());
  const { Resvg } = yield* resvg;
  return yield* svgParams(url.searchParams).pipe(
    Effect.flatMap((params) => drawSvg(Resvg, svgText, params)),
    Effect.map((result) => {
      const png = result.parts[0]?.bytes ?? new Uint8Array();
      return new Response(png, {
        headers: {
          "content-type": "application/octet-stream",
          "x-teak-manifest": encodeManifest(result),
        },
      });
    }),
    Effect.catch((error) => Effect.succeed(errorResponse(error)))
  );
});

export class FakeMediaRenderer {
  fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== RENDERER_JOBS.svg.path) {
      return Effect.runPromise(
        Effect.sync(() => rendererUnavailable("container_missing"))
      );
    }
    return Effect.runPromise(
      drawRequest(request).pipe(
        Effect.catch(() =>
          Effect.sync(() => rendererUnavailable("svg_draw_failed"))
        )
      ),
      { signal: request.signal }
    );
  }
}
