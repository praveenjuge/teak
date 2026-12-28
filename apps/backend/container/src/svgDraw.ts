import type * as Resvg from "@resvg/resvg-wasm";
import { Effect } from "effect";
import { type JobError, unsupported } from "./errors";
import type { JobResult } from "./manifest";
import { extractPalette } from "./palette";
import type { SvgParams } from "./params";

export type ResvgModule = typeof Resvg;

const MAX_SVG_STRIP_EDGE = 65_536;

export const drawFailed = () => unsupported("Could not draw the SVG");

const resource = <A extends { free: () => void }>(make: () => A) =>
  Effect.acquireRelease(
    Effect.try({ try: make, catch: () => drawFailed() }),
    (value) => Effect.sync(() => value.free())
  );

/** resvg's pixels are premultiplied; the palette reads straight colours. */
export function unpremultiply(pixels: Uint8Array): Uint8Array {
  const straight = new Uint8Array(pixels.length);
  for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
    const alpha = pixels[offset + 3] ?? 0;
    straight[offset + 3] = alpha;
    if (alpha === 0) {
      continue;
    }
    for (let channel = 0; channel < 3; channel++) {
      straight[offset + channel] = Math.min(
        255,
        Math.round(((pixels[offset + channel] ?? 0) * 255) / alpha)
      );
    }
  }
  return straight;
}

/**
 * Draws an SVG to a PNG of at most `edge` pixels on its long side, with its
 * own dimensions, and with `palette` the colours of what it drew. Runs on
 * any loaded resvg: the renderer's, or the local dev stack's stand-in.
 */
export const drawSvg = Effect.fn("drawSvg")(
  function* (Resvg: ResvgModule["Resvg"], svgText: string, params: SvgParams) {
    const font = { defaultFontFamily: "sans-serif", loadSystemFonts: false };
    const natural = yield* resource(() => new Resvg(svgText, { font }));
    const naturalWidth = natural.width;
    const naturalHeight = natural.height;
    const longestEdge = Math.max(naturalWidth, naturalHeight);
    if (!(longestEdge >= 1 && Number.isFinite(longestEdge))) {
      return yield* Effect.fail(drawFailed());
    }
    // One scale for both sides, from the longest. A side under half a pixel
    // rounds to zero and resvg refuses it, so a thin rule (1200×4 at 64 px)
    // keeps a short side of one pixel and a long side past `edge`; one so
    // thin that its strip would be millions of pixels long fails instead.
    const shortestEdge = Math.min(naturalWidth, naturalHeight);
    let zoom = Math.min(1, params.edge / longestEdge);
    if (shortestEdge * zoom < 1) {
      zoom = 1 / shortestEdge;
    }
    if (!(longestEdge * zoom <= MAX_SVG_STRIP_EDGE)) {
      return yield* Effect.fail(drawFailed());
    }
    const renderer =
      zoom === 1
        ? natural
        : yield* resource(
            () =>
              new Resvg(svgText, {
                font,
                fitTo: { mode: "zoom", value: zoom },
              })
          );
    const image = yield* resource(() => renderer.render());
    return yield* Effect.try({
      try: (): JobResult => ({
        facts: null,
        parts: [
          {
            name: "png",
            type: "image/png",
            bytes: new Uint8Array(image.asPng()),
          },
        ],
        extra: {
          height: image.height,
          originalHeight: naturalHeight,
          originalWidth: naturalWidth,
          width: image.width,
          ...(params.palette
            ? {
                palette: extractPalette(unpremultiply(image.pixels)).map(
                  (swatch) => swatch.hex
                ),
              }
            : {}),
        },
      }),
      catch: () => drawFailed(),
    });
  },
  (effect) => Effect.scoped(effect) as Effect.Effect<JobResult, JobError>
);
