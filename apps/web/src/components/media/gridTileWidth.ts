/**
 * The `sizes` of a tile's picture: its own width once laid out (`auto`, for
 * lazy pictures), else about what a tile takes of the window (two columns on a
 * phone, up to five on a wide screen). The browser picks the 256, 384 or 512 px
 * copy (`gridImageSrcSet`) that fits.
 *
 * It never changes: a new `sizes` makes the browser load the picture again,
 * and it shows blank meanwhile.
 */
export const TILE_SIZES =
  "auto, (max-width: 640px) 50vw, (max-width: 1160px) 30vw, calc(20vw - 64px)";
