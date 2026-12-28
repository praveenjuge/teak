import { Effect } from "effect";
import type { RendererEnv } from "../media/rendererClient";
import { OpFailure } from "../ops/opFailure";
import { FilesBucket, R2ReadFailed } from "../services";
import {
  type RenderedSvg,
  renderSvgToPng,
  type SvgRenderError,
} from "./svgRenderer";

export { type RenderedSvg, SvgRenderFailed } from "./svgRenderer";

export const MAX_SVG_SOURCE_BYTES = 10 * 1024 * 1024;

const XML_TYPES = new Set(["application/xml", "text/xml"]);

/**
 * An SVG by its type, or a `.svg` key stored without a type or with a
 * generic XML one. Every image path decides this the same way.
 */
export const isSvgObject = (key: string, contentType?: string): boolean =>
  contentType === "image/svg+xml" ||
  (key.toLowerCase().endsWith(".svg") &&
    (!contentType || XML_TYPES.has(contentType)));

export interface SourceVersion {
  httpEtag: string;
  size: number;
}

export const unchanged = (
  object: SourceVersion,
  expected: SourceVersion
): Effect.Effect<void, OpFailure> =>
  object.httpEtag === expected.httpEtag && object.size === expected.size
    ? Effect.void
    : Effect.fail(new OpFailure("source_changed"));

/** What reading and drawing a stored SVG fails with. */
export type StoredSvgError = R2ReadFailed | SvgRenderError;

export interface SvgEnv extends RendererEnv {
  BUCKET: R2Bucket;
}

export const discardBody = (object: R2ObjectBody): Effect.Effect<void> =>
  Effect.ignore(Effect.tryPromise(() => object.body.cancel()));

/**
 * Draws a stored SVG in the media renderer (at most `edge` pixels on its long
 * side) and reads its own dimensions, and with `palette` its colours. With
 * `expected`, refuses a file that changed.
 */
export const storedSvg = (
  env: SvgEnv,
  key: string,
  edge: number,
  options: { expected?: SourceVersion; palette?: boolean } = {}
): Effect.Effect<RenderedSvg, StoredSvgError> =>
  Effect.gen(function* () {
    const { expected } = options;
    const object = yield* FilesBucket.use((files) => files.get(key)).pipe(
      Effect.provide(FilesBucket.layer(env.BUCKET))
    );
    if (!object) {
      return yield* new OpFailure("source_not_found");
    }
    if (expected) {
      yield* unchanged(object, expected).pipe(
        Effect.tapError(() => discardBody(object))
      );
    }
    if (object.size > MAX_SVG_SOURCE_BYTES) {
      yield* discardBody(object);
      return yield* new OpFailure("source_too_large");
    }
    const svg = yield* Effect.tryPromise({
      try: () => object.arrayBuffer(),
      catch: (cause) => new R2ReadFailed({ cause, key }),
    });
    return yield* renderSvgToPng(env, new Uint8Array(svg), edge, {
      palette: options.palette,
    });
  });
