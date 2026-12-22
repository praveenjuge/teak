// Before the grid knows its width: the picture's own width once laid out
// (`auto`, for lazy pictures), else about the share of the window a tile
// takes (two columns on a phone, up to five on a wide screen).
const ESTIMATE =
  "auto, (max-width: 640px) 50vw, (max-width: 1100px) 30vw, 20vw";

/**
 * The `sizes` of a tile's picture, for a tile laid out `width` CSS pixels
 * wide, or 0 before that's known (the server render, the first paint). The
 * browser picks the 256, 384 or 512 px copy (`gridImageSrcSet`) that fits.
 */
export const tileSizes = (width: number): string =>
  width > 0 ? `${String(Math.ceil(width))}px` : ESTIMATE;
