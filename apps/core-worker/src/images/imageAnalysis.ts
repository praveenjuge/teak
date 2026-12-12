import { Data, Effect } from "effect";
import type { CoreEnv as Env } from "../index";
import { OpFailure, runOpEffect } from "../opFailure";
import { FilesBucket, type R2ReadFailed } from "../services";
import { type ExifFacts, readExifFacts } from "./exif";
import {
  bindingImageInfo,
  discardImageResponse,
  type ImageFetchFailed,
  transformedImage,
  urlProbeImageInfo,
} from "./imageFacts";
import { paletteFromPng } from "./palette";
import {
  discardBody,
  isSvgObject,
  type SourceVersion,
  type StoredSvgError,
  storedSvg,
} from "./svg";

export interface ImageAnalysisResult {
  exif?: ExifFacts;
  height: number;
  palette: string[];
  width: number;
}

const readStoredExif = (
  bucket: R2Bucket,
  sourceKey: string,
  etag: string,
  size: number
) =>
  readExifFacts(
    (offset, length) =>
      Effect.gen(function* () {
        const object = yield* Effect.tryPromise(() =>
          bucket.get(sourceKey, { range: { offset, length } })
        );
        if (!object || object.httpEtag !== etag) {
          if (object) {
            yield* discardBody(object);
          }
          return yield* new OpFailure("source_changed");
        }
        return new Uint8Array(
          yield* Effect.tryPromise(() => object.arrayBuffer())
        );
      }),
    size
  ).pipe(Effect.orElseSucceed(() => null));

/** The 64-pixel sample couldn't be read or its palette taken. */
export class ImageSampleFailed extends Data.TaggedError("ImageSampleFailed")<{
  readonly cause: unknown;
}> {}

/** What analyzing an image fails with. */
export type ImageAnalysisError =
  | ImageFetchFailed
  | ImageSampleFailed
  | StoredSvgError;

const samplePalette = (bytes: Uint8Array) =>
  paletteFromPng(bytes).pipe(
    Effect.mapError(({ cause }) => new ImageSampleFailed({ cause }))
  );

const svgAnalysis = (
  env: Env,
  sourceKey: string
): Effect.Effect<ImageAnalysisResult, StoredSvgError | ImageSampleFailed> =>
  Effect.gen(function* () {
    const rendered = yield* storedSvg(env.BUCKET, sourceKey, 64);
    return {
      height: rendered.originalHeight,
      palette: yield* samplePalette(rendered.bytes),
      width: rendered.originalWidth,
    };
  });

const rasterDimensions = (
  env: Env,
  sourceKey: string,
  source: SourceVersion,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<
  { height: number; width: number },
  OpFailure | R2ReadFailed | ImageFetchFailed
> =>
  Effect.gen(function* () {
    const bindingInfo = yield* bindingImageInfo(env, sourceKey, source);
    if (bindingInfo?.width && bindingInfo.height) {
      return { height: bindingInfo.height, width: bindingInfo.width };
    }
    const probed = yield* urlProbeImageInfo(
      env,
      sourceKey,
      origin,
      imageFetch,
      now
    );
    if (!probed) {
      return yield* new OpFailure("image_transform_failed");
    }
    if (!(probed.width && probed.height)) {
      return yield* new OpFailure("image_dimensions_missing");
    }
    return { height: probed.height, width: probed.width };
  });

/** An image's dimensions, palette and EXIF facts; SVGs drawn with resvg. */
export const imageAnalysis = (
  env: Env,
  sourceKey: string,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<ImageAnalysisResult, ImageAnalysisError> =>
  Effect.gen(function* () {
    const metadata = yield* FilesBucket.use((files) =>
      files.head(sourceKey)
    ).pipe(Effect.provide(FilesBucket.layer(env.BUCKET)));
    if (!metadata) {
      return yield* new OpFailure("source_not_found");
    }
    if (isSvgObject(sourceKey, metadata.httpMetadata?.contentType)) {
      return yield* svgAnalysis(env, sourceKey);
    }

    const [dimensions, sampleResponse, exif] = yield* Effect.all(
      [
        rasterDimensions(env, sourceKey, metadata, origin, imageFetch, now),
        Effect.acquireRelease(
          transformedImage(
            env,
            origin,
            sourceKey,
            {
              anim: false,
              fit: "scale-down",
              format: "png",
              height: 64,
              metadata: "none",
              width: 64,
            },
            imageFetch,
            now
          ),
          discardImageResponse,
          { interruptible: true }
        ),
        readStoredExif(env.BUCKET, sourceKey, metadata.httpEtag, metadata.size),
      ],
      { concurrency: 3 }
    );
    if (!sampleResponse.ok) {
      return yield* new OpFailure("image_transform_failed");
    }
    return {
      ...dimensions,
      ...(exif ? { exif } : {}),
      palette: yield* samplePalette(
        new Uint8Array(
          yield* Effect.tryPromise({
            try: () => sampleResponse.arrayBuffer(),
            catch: (cause) => new ImageSampleFailed({ cause }),
          })
        )
      ),
    };
  }).pipe(Effect.scoped);

/** {@link imageAnalysis} for the `analyze-image` op. */
export const analyzeImage = (
  env: Env,
  sourceKey: string,
  origin: string,
  imageFetch = fetch,
  now = Math.floor(Date.now() / 1000)
): Promise<ImageAnalysisResult> =>
  runOpEffect(imageAnalysis(env, sourceKey, origin, imageFetch, now));
