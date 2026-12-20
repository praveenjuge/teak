import { Data, Effect } from "effect";
import { RENDERER_JOBS } from "../../container/src/protocol";
import type { ContainerCallFailed } from "../media/containerPool";
import { readPalette } from "../media/mediaJobs";
import {
  RendererBadRequest,
  RendererDeclined,
  type RendererEnv,
  type RendererSource,
  renderer,
} from "../media/rendererClient";
import type { OpFailure } from "../opFailure";

const MAX_SVG_RENDER_EDGE = 2048;
// A 2048 × 2048 RGBA PNG that doesn't compress at all, plus its headers.
const MAX_SVG_PNG_BYTES = 2048 * 2048 * 4 + 64 * 1024;

export interface RenderedSvg {
  bytes: Uint8Array;
  height: number;
  originalHeight: number;
  originalWidth: number;
  /** With `palette`, the colours of what it drew. */
  palette?: string[];
  width: number;
}

/** resvg couldn't read or draw the SVG. */
export class SvgRenderFailed extends Data.TaggedError("SvgRenderFailed")<{
  readonly cause: unknown;
}> {}

/**
 * What drawing an SVG fails with: the SVG itself, or the renderer being
 * unreachable (an `OpFailure`, which a run retries).
 */
export type SvgRenderError = OpFailure | ContainerCallFailed | SvgRenderFailed;

const positiveInteger = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) > 0
    ? (value as number)
    : null;

const positiveNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

export const bytesSource =
  (bytes: Uint8Array, contentType: string) => (): Promise<RendererSource> =>
    Effect.runPromise(
      Effect.sync(() => ({
        body: new Blob([bytes]).stream(),
        contentType,
        size: bytes.byteLength,
      }))
    );

/**
 * Draws an SVG in the media renderer (resvg) to a PNG of at most `edge`
 * pixels on its long side, and reads its own dimensions. An SVG resvg can't
 * draw fails with `SvgRenderFailed`.
 */
export const renderSvgToPng = (
  env: RendererEnv,
  svg: Uint8Array,
  edge = MAX_SVG_RENDER_EDGE,
  options: { palette?: boolean } = {}
): Effect.Effect<RenderedSvg, SvgRenderError> => {
  const boundedEdge = Math.max(
    1,
    Math.min(MAX_SVG_RENDER_EDGE, Math.round(edge))
  );
  return renderer(env, {
    openSource: bytesSource(svg, "image/svg+xml"),
    outputs: {
      png: { kind: "png", maxBytes: MAX_SVG_PNG_BYTES, required: true },
    },
    path: `${RENDERER_JOBS.svg.path}?edge=${boundedEdge}${
      options.palette ? "&palette=1" : ""
    }`,
    timeoutMs: RENDERER_JOBS.svg.wallClockMs,
  }).pipe(
    Effect.catchIf(
      (error) =>
        error instanceof RendererDeclined ||
        error instanceof RendererBadRequest,
      (cause) => Effect.fail(new SvgRenderFailed({ cause }))
    ),
    Effect.flatMap(({ manifest, parts }) => {
      const bytes = parts.get("png");
      const width = positiveInteger(manifest.width);
      const height = positiveInteger(manifest.height);
      const originalWidth = positiveNumber(manifest.originalWidth);
      const originalHeight = positiveNumber(manifest.originalHeight);
      if (!(bytes && width && height && originalWidth && originalHeight)) {
        return Effect.fail(
          new SvgRenderFailed({ cause: new Error("svg_manifest_invalid") })
        );
      }
      const palette = options.palette
        ? (readPalette(manifest.palette) ?? [])
        : undefined;
      return Effect.succeed({
        bytes,
        height,
        originalHeight,
        originalWidth,
        width,
        ...(palette ? { palette } : {}),
      });
    })
  );
};
