import { GRID_IMAGE_EDGE, GRID_IMAGE_WIDTHS } from "@teak/shared/files/images";

// Before the grid knows its width: the picture's own width once laid out
// (`auto`, for lazy pictures), else about the share of the window a tile
// takes (two columns on a phone, up to five on a wide screen).
const ESTIMATE =
  "auto, (max-width: 640px) 50vw, (max-width: 1100px) 30vw, 20vw";

const COPIES = [...GRID_IMAGE_WIDTHS, GRID_IMAGE_EDGE];

/**
 * The `sizes` of a tile's picture, for a tile laid out `width` CSS pixels
 * wide, or 0 before that's known (the server render, the first paint). The
 * browser picks the 256, 384 or 512 px copy (`gridImageSrcSet`) that fits.
 *
 * A new `sizes` makes the browser load the picture again, and it shows blank
 * meanwhile. So this only names the copy to use, and stays the same while the
 * tile's width changes a little.
 */
export const tileSizes = (
  width: number,
  density = globalThis.devicePixelRatio || 1
): string => {
  if (width <= 0) {
    return ESTIMATE;
  }
  const copy =
    COPIES.find((edge) => edge >= width * density) ?? GRID_IMAGE_EDGE;
  return `${String(copy / density)}px`;
};
