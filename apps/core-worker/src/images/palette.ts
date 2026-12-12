import { PhotonImage } from "@cf-wasm/photon";
import { Effect } from "effect";
import { extractPalette } from "../../container/src/palette";

export const paletteFromPng = (bytes: Uint8Array) =>
  Effect.acquireUseRelease(
    Effect.try(() => PhotonImage.new_from_byteslice(bytes)),
    (image) =>
      Effect.try(() =>
        extractPalette(image.get_raw_pixels()).map((swatch) => swatch.hex)
      ),
    (image) => Effect.sync(() => image.free())
  );
