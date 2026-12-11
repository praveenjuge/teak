import { imageTypeForExtension } from "@teak/shared/files/mediaTypes";
import { Effect } from "effect";
import type { CoreEnv as Env } from "../index";
import { MediaStoreFailed } from "../media/mediaJobs";
import { OpFailure, runOpEffect } from "../opFailure";
import {
  FILES_PROCESSOR_VERSION,
  type FilesFinalizeImageParams,
  type FilesFinalizeImageResult,
} from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services";
import { inspectImageContainer } from "./imageContainer";
import {
  bindingImageInfo,
  type ImageFetchFailed,
  type RasterInfo,
  urlProbeImageInfo,
} from "./imageFacts";
import {
  discardBody,
  isSvgObject,
  type SourceVersion,
  type StoredSvgError,
  storedSvg,
  unchanged,
} from "./svg";

const MAX_CONTAINER_FALLBACK_BYTES = 1024 * 1024;
const MAX_IMAGE_DIMENSION = 10_000;

export interface FinalizeImageFacts {
  decodedFormat: string;
  height: number | null;
  width: number | null;
}

export const normalizeDecodedFormat = (
  raw: string,
  objectKey: string
): string => {
  const normalized = raw.trim().toLowerCase();
  if (normalized.includes("/")) {
    return normalized.startsWith("image/") ? normalized : "";
  }
  return (
    imageTypeForExtension(normalized) ??
    (objectKey.toLowerCase().endsWith(`.${normalized}`)
      ? `image/${normalized}`
      : "")
  );
};

/** The facts of a raster `info`, or null when it isn't a decodable image. */
const rasterFacts = (
  info: RasterInfo,
  sourceKey: string
): FinalizeImageFacts | null => {
  const decodedFormat = normalizeDecodedFormat(info.format, sourceKey);
  return decodedFormat && info.width && info.height
    ? { decodedFormat, height: info.height, width: info.width }
    : null;
};

/** What finalizing an image upload fails with. */
export type FinalizeImageError =
  | ImageFetchFailed
  | MediaStoreFailed
  | StoredSvgError;

const svgFacts = (
  bucket: R2Bucket,
  sourceKey: string,
  expected: SourceVersion
): Effect.Effect<FinalizeImageFacts, StoredSvgError> =>
  storedSvg(bucket, sourceKey, 64, expected).pipe(
    Effect.map((rendered) => ({
      decodedFormat: "image/svg+xml",
      height: rendered.originalHeight,
      width: rendered.originalWidth,
    }))
  );

const rasterInfoFacts = (
  env: Env,
  sourceKey: string,
  expected: SourceVersion,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<
  FinalizeImageFacts | null,
  OpFailure | R2ReadFailed | ImageFetchFailed
> =>
  Effect.gen(function* () {
    const bindingInfo = yield* bindingImageInfo(env, sourceKey, expected);
    // The binding gives an SVG no raster dimensions; the URL probe reads them.
    if (bindingInfo && bindingInfo.format !== "image/svg+xml") {
      const facts = rasterFacts(bindingInfo, sourceKey);
      if (!facts) {
        return yield* new OpFailure("not_an_image");
      }
      return facts;
    }
    const probed = yield* urlProbeImageInfo(
      env,
      sourceKey,
      origin,
      imageFetch,
      now
    );
    return probed ? rasterFacts(probed, sourceKey) : null;
  });

const validatedContainerFacts = (
  bucket: R2Bucket,
  sourceKey: string,
  expected: SourceVersion
): Effect.Effect<FinalizeImageFacts, OpFailure | R2ReadFailed> =>
  Effect.gen(function* () {
    if (expected.size > MAX_CONTAINER_FALLBACK_BYTES) {
      return yield* new OpFailure("not_an_image");
    }
    const object = yield* readSource(bucket, sourceKey);
    yield* unchanged(object, expected).pipe(
      Effect.tapError(() => discardBody(object))
    );
    const bytes = yield* Effect.tryPromise({
      try: () => object.arrayBuffer(),
      catch: (cause) => new R2ReadFailed({ cause, key: sourceKey }),
    });
    const facts = inspectImageContainer(new Uint8Array(bytes));
    if (!facts) {
      return yield* new OpFailure("not_an_image");
    }
    return facts;
  });

/** The stored source's body, or `source_not_found`. */
const readSource = (
  bucket: R2Bucket,
  key: string
): Effect.Effect<R2ObjectBody, OpFailure | R2ReadFailed> =>
  FilesBucket.use((files) => files.get(key)).pipe(
    Effect.provide(FilesBucket.layer(bucket)),
    Effect.flatMap((object) =>
      object
        ? Effect.succeed(object)
        : Effect.fail(new OpFailure("source_not_found"))
    )
  );

/**
 * Checks an uploaded image (its real format and dimensions) and copies it to
 * its destination with that format as its type.
 */
export const finalizeImage = (
  env: Env,
  params: FilesFinalizeImageParams,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<FilesFinalizeImageResult, FinalizeImageError> =>
  Effect.gen(function* () {
    const { destinationKey, sourceKey } = params;
    const metadata = yield* FilesBucket.use((files) =>
      files.head(sourceKey)
    ).pipe(Effect.provide(FilesBucket.layer(env.BUCKET)));
    if (!metadata) {
      return yield* new OpFailure("source_not_found");
    }
    const expectedEtag =
      typeof params.expectedEtag === "string" && params.expectedEtag
        ? params.expectedEtag
        : null;
    const expectedSize =
      typeof params.expectedSize === "number" ? params.expectedSize : null;
    if (
      (expectedEtag && metadata.httpEtag !== expectedEtag) ||
      (expectedSize !== null && metadata.size !== expectedSize)
    ) {
      return yield* new OpFailure("source_changed");
    }

    const facts = isSvgObject(sourceKey, metadata.httpMetadata?.contentType)
      ? yield* svgFacts(env.BUCKET, sourceKey, metadata)
      : ((yield* rasterInfoFacts(
          env,
          sourceKey,
          metadata,
          origin,
          imageFetch,
          now
        )) ??
        // Cloudflare can reject a small browser-compatible image as
        // incomplete. Accept that edge case only after validating the
        // complete, bounded container and reading trusted dimensions.
        (yield* validatedContainerFacts(env.BUCKET, sourceKey, metadata)));

    if (
      (facts.width !== null && facts.width > MAX_IMAGE_DIMENSION) ||
      (facts.height !== null && facts.height > MAX_IMAGE_DIMENSION)
    ) {
      return yield* new OpFailure("image_dimensions_too_large");
    }

    const source = yield* readSource(env.BUCKET, sourceKey);
    yield* unchanged(source, metadata).pipe(
      Effect.tapError(() => discardBody(source))
    );
    const stored = yield* Effect.tryPromise({
      try: async () =>
        await env.BUCKET.put(destinationKey, source.body, {
          httpMetadata: {
            ...source.httpMetadata,
            contentType: facts.decodedFormat,
          },
          customMetadata: {
            ...source.customMetadata,
            decodedFormat: facts.decodedFormat,
            processorVersion: FILES_PROCESSOR_VERSION,
            sourceEtag: source.httpEtag,
          },
        }),
      catch: (cause) => new MediaStoreFailed({ cause, key: destinationKey }),
    });

    return {
      decodedFormat: facts.decodedFormat,
      destinationKey,
      height: facts.height,
      sourceEtag: source.httpEtag,
      storedEtag: stored.httpEtag,
      storedFileSize: source.size,
      storedMimeType: facts.decodedFormat,
      width: facts.width,
    };
  });

/** {@link finalizeImage} for the `finalize-image-upload` op. */
export const finalizeImageUpload = (
  env: Env,
  params: FilesFinalizeImageParams,
  origin: string,
  imageFetch: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000)
): Promise<FilesFinalizeImageResult> =>
  runOpEffect(finalizeImage(env, params, origin, imageFetch, now));
