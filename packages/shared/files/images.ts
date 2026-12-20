import { platformValue } from "../utils/platformValue";

// The image URLs the Core Worker serves, for clients that recover a
// rendition whose signed URL expired.
export const FILES_IMAGE_PATH = "/__images/v1" as const;
export const FILES_IMAGE_SOURCE_PATH = "/__image-source/v1" as const;

export const FILES_IMAGE_RENDITIONS = [
  "tiny",
  "compact",
  "grid",
  "detail",
] as const;
export type FilesImageRendition = (typeof FILES_IMAGE_RENDITIONS)[number];

/**
 * Narrower widths a `grid` image URL also serves, picked with `?w=`: grid
 * tiles show about 180 px wide (360 on a 2x screen), and the grid
 * rendition is 512. The URL's signature covers the rendition, so the app
 * asks for these from the same signed link, and only these widths are
 * served, so the number of different transformations stays small.
 */
export const GRID_IMAGE_WIDTHS = [256, 384] as const;
export const GRID_IMAGE_EDGE = 512;
export const FILES_IMAGE_WIDTH_PARAM = "w";

/**
 * The width a `grid` image URL asks for: undefined for the rendition's
 * own, null for a width it doesn't serve (or `w` on another rendition).
 */
export const requestedImageWidth = (
  rendition: FilesImageRendition,
  value: string | null
): number | null | undefined => {
  if (value === null) {
    return;
  }
  const width = Number(value);
  return rendition === "grid" &&
    (GRID_IMAGE_WIDTHS as readonly number[]).includes(width)
    ? width
    : null;
};

/**
 * A `srcset` for a signed `grid` image URL: its 256 and 384 px widths and
 * the URL itself at 512. Undefined for any other URL (an outside image, a
 * stand-in, another rendition).
 */
export const gridImageSrcSet = (
  url: string | undefined
): string | undefined => {
  if (!url?.includes(`${FILES_IMAGE_PATH}/grid/`) || url.includes("&w=")) {
    return;
  }
  const join = url.includes("?") ? "&" : "?";
  return [
    ...GRID_IMAGE_WIDTHS.map(
      (width) =>
        `${url}${join}${FILES_IMAGE_WIDTH_PARAM}=${String(width)} ${String(width)}w`
    ),
    `${url} ${String(GRID_IMAGE_EDGE)}w`,
  ].join(", ");
};

export const isFilesImageRendition = (
  value: unknown
): value is FilesImageRendition =>
  typeof value === "string" &&
  (FILES_IMAGE_RENDITIONS as readonly string[]).includes(value);

const decodeImageKey = (encoded: string): string | null => {
  const key = platformValue(() => decodeURIComponent(encoded));
  return key && !key.includes("\0") ? key : null;
};

export const parseFilesImagePath = (
  pathname: string
): { key: string; rendition: FilesImageRendition } | null => {
  const match = new RegExp(`^${FILES_IMAGE_PATH}/([^/]+)/(.+)$`, "u").exec(
    pathname
  );
  const rendition = match?.[1];
  const key = decodeImageKey(match?.[2] ?? "");
  return isFilesImageRendition(rendition) && key ? { key, rendition } : null;
};

export const parseFilesImageSourcePath = (pathname: string): string | null => {
  const prefix = `${FILES_IMAGE_SOURCE_PATH}/`;
  return pathname.startsWith(prefix)
    ? decodeImageKey(pathname.slice(prefix.length))
    : null;
};
