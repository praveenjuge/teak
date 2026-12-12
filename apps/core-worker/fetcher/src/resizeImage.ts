import {
  initPhoton,
  PhotonImage,
  resize,
  SamplingFilter,
} from "@cf-wasm/photon/others";
import { Effect } from "effect";
import type { FetchedAsset } from "../../src/pageArchive/inline";
import type { ResizeImage } from "./jobs";

/** 16 megapixels: 64 MiB decoded, so one image can't take the instance. */
export const RESIZE_MAX_PIXELS = 16_000_000;
const JPEG_QUALITY = 82;
/** GIFs stay as they are: Photon would keep only the first frame. */
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

const hasAlpha = (image: PhotonImage): boolean => {
  const pixels = image.get_raw_pixels();
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) {
      return true;
    }
  }
  return false;
};

/**
 * Scales a wide image down to `width` in WebAssembly: an untrusted image is
 * decoded in Photon's sandboxed memory, never by native code. A JPEG comes
 * out as JPEG; anything with transparency as PNG. Null keeps the original:
 * an image Photon can't read, one too big to decode, or a result no smaller.
 */
const resizeEffect = Effect.fn("resizeWithPhoton")(function* (
  asset: FetchedAsset,
  width: number
): Effect.fn.Return<FetchedAsset | null> {
  const contentType = asset.contentType.split(";")[0]?.trim().toLowerCase();
  const sourceWidth = asset.width ?? 0;
  const sourceHeight = asset.height ?? 0;
  if (
    !(contentType && RESIZABLE.has(contentType)) ||
    sourceWidth <= width ||
    sourceHeight <= 0 ||
    sourceWidth * sourceHeight > RESIZE_MAX_PIXELS
  ) {
    return null;
  }
  const height = Math.max(1, Math.round((sourceHeight * width) / sourceWidth));
  return yield* Effect.gen(function* () {
    const release = (image: PhotonImage) => Effect.sync(() => image.free());
    const source = yield* Effect.acquireRelease(
      Effect.try(() => PhotonImage.new_from_byteslice(asset.body)),
      release
    );
    const resized = yield* Effect.acquireRelease(
      Effect.try(() => resize(source, width, height, SamplingFilter.Triangle)),
      release
    );
    return yield* Effect.try(() => {
      const png = contentType !== "image/jpeg" && hasAlpha(resized);
      const body = png
        ? resized.get_bytes()
        : resized.get_bytes_jpeg(JPEG_QUALITY);
      if (body.byteLength === 0 || body.byteLength >= asset.body.byteLength) {
        return null;
      }
      return {
        body,
        contentType: png ? "image/png" : "image/jpeg",
        height,
        width,
      };
    });
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => null)
  );
});

export const resizeWithPhoton = (
  asset: FetchedAsset,
  width: number
): FetchedAsset | null => Effect.runSync(resizeEffect(asset, width));

/**
 * Photon, started from its module's bytes, as the archive's resizer. Every
 * entry point shares one module, so one already started is used as it is.
 */
export const createPhotonResizer = (
  wasm: Uint8Array<ArrayBuffer>
): ResizeImage => {
  if (!initPhoton.initialized) {
    initPhoton.sync({ module: new WebAssembly.Module(wasm) });
  }
  return (asset, width) => Effect.runPromise(resizeEffect(asset, width));
};
