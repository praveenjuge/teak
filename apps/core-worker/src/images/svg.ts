import { Data, Effect } from "effect";
import { OpFailure } from "../opFailure";
import { FilesBucket, type R2ReadFailed } from "../services";
import { renderSvgToPng } from "./wasm";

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

/** The same check as an Effect: fails with `source_changed`. */
export const unchanged = (
  object: SourceVersion,
  expected: SourceVersion
): Effect.Effect<void, OpFailure> =>
  object.httpEtag === expected.httpEtag && object.size === expected.size
    ? Effect.void
    : Effect.fail(new OpFailure("source_changed"));

/** resvg couldn't read or draw the SVG. */
export class SvgRenderFailed extends Data.TaggedError("SvgRenderFailed")<{
  readonly cause: unknown;
}> {}

export type RenderedSvg = Effect.Success<ReturnType<typeof renderSvgToPng>>;

/** What reading and drawing a stored SVG fails with. */
export type StoredSvgError = OpFailure | R2ReadFailed | SvgRenderFailed;

/** Leaves the body unread: cancels it, ignoring a cancel that fails. */
export const discardBody = (object: R2ObjectBody): Effect.Effect<void> =>
  Effect.ignore(Effect.tryPromise(() => object.body.cancel()));

/**
 * Renders a stored SVG with resvg (at most `edge` pixels on its long side)
 * and reads its own dimensions. With `expected`, refuses a file that changed.
 */
export const storedSvg = (
  bucket: R2Bucket,
  key: string,
  edge: number,
  expected?: SourceVersion
): Effect.Effect<RenderedSvg, StoredSvgError> =>
  Effect.gen(function* () {
    const object = yield* FilesBucket.use((files) => files.get(key)).pipe(
      Effect.provide(FilesBucket.layer(bucket))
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
    return yield* Effect.tryPromise({
      try: () => object.text(),
      catch: (cause) => new SvgRenderFailed({ cause }),
    }).pipe(
      Effect.flatMap((svg) =>
        renderSvgToPng(svg, edge).pipe(
          Effect.mapError(({ cause }) => new SvgRenderFailed({ cause }))
        )
      )
    );
  });
