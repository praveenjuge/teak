import { Effect, Semaphore } from "effect";
import type { FetchedAsset } from "../../src/pageArchive/inline";
import type { ResizeImage } from "./jobs";

/** 16 megapixels: 64 MiB decoded, so one image can't take the instance. */
export const RESIZE_MAX_PIXELS = 16_000_000;
const QUALITY = 82;
/** GIFs stay as they are: only their first frame would be kept. */
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Bun decodes off the main thread, so without this every image of a page
 * would be in memory at once.
 */
const oneAtATime = Semaphore.makeUnsafe(1);

/**
 * Scales a wide image down to `width` with Bun's own codecs. They are native
 * code, not a WebAssembly sandbox: what contains an image from a stranger is
 * this Container (an unprivileged user, no secrets, no bindings) and the pixel
 * cap, which Bun checks against the image's own header. A JPEG comes out as
 * JPEG, upright; a PNG or WebP as WebP, which keeps transparency. Null keeps
 * the original: an image Bun can't read, one too big to decode, or a result
 * no smaller.
 */
export const resizeImage: ResizeImage = Effect.fn("resizeImage")(function* (
  asset: FetchedAsset,
  width: number
): Effect.fn.Return<FetchedAsset | null> {
  const contentType = asset.contentType.split(";")[0]?.trim().toLowerCase();
  if (
    !(contentType && RESIZABLE.has(contentType)) ||
    (asset.width ?? 0) <= width
  ) {
    return null;
  }
  const jpeg = contentType === "image/jpeg";
  return yield* Effect.gen(function* () {
    const image = yield* Effect.try(() => {
      const resized = new Bun.Image(asset.body, {
        maxPixels: RESIZE_MAX_PIXELS,
      }).resize(width, undefined, {
        filter: "bilinear",
        withoutEnlargement: true,
      });
      return jpeg
        ? resized.jpeg({ quality: QUALITY })
        : resized.webp({ quality: QUALITY });
    });
    const body = yield* Effect.tryPromise(() => image.bytes());
    if (body.byteLength === 0 || body.byteLength >= asset.body.byteLength) {
      return null;
    }
    return {
      body,
      contentType: jpeg ? "image/jpeg" : "image/webp",
      height: image.height,
      width: image.width,
    };
  }).pipe(
    // An interrupted decode still runs, so it keeps its turn until it ends.
    Effect.uninterruptible,
    Semaphore.withPermit(oneAtATime),
    Effect.orElseSucceed(() => null)
  );
});
