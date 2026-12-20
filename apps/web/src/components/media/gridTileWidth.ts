import { createContext, useContext } from "react";

/**
 * The width the grid lays its tiles out at, in CSS pixels, or 0 before the
 * grid has measured itself (the server render, the first paint). Pictures
 * in tiles use it for `sizes`, so the browser picks the 256, 384 or 512 px
 * copy of a grid image (`gridImageSrcSet`) that fits.
 */
export const GridTileWidth = createContext(0);

// Before the grid knows its width: the picture's own width once laid out
// (`auto`, for lazy pictures), else about the share of the window a tile
// takes (two columns on a phone, up to five on a wide screen).
const ESTIMATE =
  "auto, (max-width: 640px) 50vw, (max-width: 1100px) 30vw, 20vw";

export const useGridTileSizes = (): string => {
  const width = useContext(GridTileWidth);
  return width > 0 ? `${String(Math.ceil(width))}px` : ESTIMATE;
};
