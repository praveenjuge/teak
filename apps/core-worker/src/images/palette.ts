import { Effect } from "effect";
import { extractPalette } from "../../container/src/palette";
import { decodePng } from "./pngPixels";

/** The colours of a small PNG sample, decoded without a WASM codec. */
export const paletteFromPng = (bytes: Uint8Array) =>
  Effect.try(() =>
    extractPalette(decodePng(bytes).pixels).map((swatch) => swatch.hex)
  );
