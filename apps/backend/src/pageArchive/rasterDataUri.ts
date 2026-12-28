/**
 * An inlined picture. It has its own file because the Worker reads it too:
 * importing `articleParse.ts` there would bundle the whole article parser,
 * which only the fetcher container runs.
 */
export const RASTER_DATA_URI =
  /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp));base64,/iu;
