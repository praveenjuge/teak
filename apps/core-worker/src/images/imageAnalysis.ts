import { Data, Effect } from "effect";
import { RENDERER_JOBS } from "../../container/src/protocol";
import type { CoreEnv as Env } from "../index";
import type { ContainerError } from "../media/containerPool";
import { readPalette } from "../media/mediaJobs";
import {
  RendererBadRequest,
  RendererDeclined,
  renderer,
} from "../media/rendererClient";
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
import { bytesSource } from "./svgRenderer";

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

export class ImageSampleFailed extends Data.TaggedError("ImageSampleFailed")<{
  readonly cause: unknown;
}> {}

export type ImageAnalysisError =
  | ContainerError
  | ImageFetchFailed
  | ImageSampleFailed
  | StoredSvgError;

/**
 * The colours of the 64 px sample: read in plain JavaScript when it is a PNG
 * the Worker decodes, which is most of them. Image Resizing can answer in
 * another format (a JPEG or WebP), so anything else goes to the media
 * renderer (ffmpeg). A sample even that can't read has no colours; an
 * unreachable renderer fails, so the run retries.
 */
const samplePalette = (env: Env, bytes: Uint8Array) =>
  paletteFromPng(bytes).pipe(
    Effect.catch(() =>
      renderer(env, {
        openSource: bytesSource(bytes, "application/octet-stream"),
        outputs: {},
        path: `${RENDERER_JOBS.animationPalette.path}?frames=1`,
        timeoutMs: RENDERER_JOBS.animationPalette.wallClockMs,
      }).pipe(
        Effect.map(({ manifest }) => readPalette(manifest.palette) ?? []),
        Effect.catchIf(
          (error) =>
            error instanceof RendererDeclined ||
            error instanceof RendererBadRequest,
          () => Effect.succeed([] as string[])
        )
      )
    )
  );

const svgAnalysis = (
  env: Env,
  sourceKey: string
): Effect.Effect<ImageAnalysisResult, StoredSvgError> =>
  Effect.gen(function* () {
    const rendered = yield* storedSvg(env, sourceKey, 64, { palette: true });
    return {
      height: rendered.originalHeight,
      palette: rendered.palette ?? [],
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

/**
 * An image's dimensions, palette and EXIF facts; SVGs drawn with resvg in
 * the media renderer.
 */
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
        env,
        new Uint8Array(
          yield* Effect.tryPromise({
            try: () => sampleResponse.arrayBuffer(),
            catch: (cause) => new ImageSampleFailed({ cause }),
          })
        )
      ),
    };
  }).pipe(Effect.scoped);

export const analyzeImage = (
  env: Env,
  sourceKey: string,
  origin: string,
  imageFetch = fetch,
  now = Math.floor(Date.now() / 1000)
): Promise<ImageAnalysisResult> =>
  runOpEffect(imageAnalysis(env, sourceKey, origin, imageFetch, now));
