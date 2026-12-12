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

export const isFilesImageRendition = (
  value: unknown
): value is FilesImageRendition =>
  typeof value === "string" &&
  (FILES_IMAGE_RENDITIONS as readonly string[]).includes(value);

const decodeImageKey = (encoded: string): string | null => {
  const key = platformValue(() => decodeURIComponent(encoded));
  return key && !key.includes("\0") ? key : null;
};

/**
 * The rendition and storage key an image URL's path asks for
 * (`/__images/v1/<rendition>/<key>`), or null for any other path.
 */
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

/**
 * The storage key an image source URL's path asks for
 * (`/__image-source/v1/<key>`), or null for any other path.
 */
export const parseFilesImageSourcePath = (pathname: string): string | null => {
  const prefix = `${FILES_IMAGE_SOURCE_PATH}/`;
  return pathname.startsWith(prefix)
    ? decodeImageKey(pathname.slice(prefix.length))
    : null;
};
