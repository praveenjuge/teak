import {
  inferFileFormat,
  MAX_FILE_NAME_LENGTH,
} from "@teak/shared/files/fileFormats";
import { Option } from "effect";

const FALLBACK_NAME = "download";
const UNKNOWN_TYPE = "application/octet-stream";
const SERVED_MEDIA =
  /^\s*(?:(?:image|video|audio)\/|application\/(?:pdf|mp4)\b)/iu;

const EXTENDED_NAME = /(?:^|;)\s*filename\*\s*=\s*"?utf-8'[^']*'([^";]+)/iu;
const QUOTED_NAME = /(?:^|;)\s*filename\s*=\s*"((?:\\.|[^"\\])*)"/iu;
const TOKEN_NAME = /(?:^|;)\s*filename\s*=\s*([^";]+)/iu;

const decodeComponent = Option.liftThrowable(decodeURIComponent);
const decodedOr = (name: string) =>
  Option.getOrElse(decodeComponent(name), () => name);

/** `filename*` carries the real name; `filename` is its ASCII fallback. */
const headerName = (disposition: string): string | undefined =>
  EXTENDED_NAME.exec(disposition)?.[1] ??
  QUOTED_NAME.exec(disposition)?.[1]?.replace(/\\(["\\])/gu, "$1") ??
  TOKEN_NAME.exec(disposition)?.[1];

/** The last part of a path, without the characters Teak refuses. */
const baseName = (name: string): string | undefined =>
  decodedOr(name.trim())
    .replace(/\p{Cc}/gu, "")
    .split(/[\\/]/u)
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..")
    .pop();

const splitExtension = (name: string): [stem: string, extension: string] => {
  // Design tokens are the one format told apart by two extensions.
  const dot = /\.tokens\.json$/iu.test(name)
    ? name.length - ".tokens.json".length
    : name.lastIndexOf(".");
  return dot < 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
};

const namesFormat = (extension: string) =>
  inferFileFormat({
    fileName: `${FALLBACK_NAME}.${extension}`,
    mimeType: UNKNOWN_TYPE,
  }) !== null;

/**
 * Image hosts often answer a `.jpg` address with WebP or AVIF. Teak refuses a
 * name that contradicts the file's type, so the name takes the served type's
 * extension. Only media: text files are served under all sorts of types.
 */
const matchServedType = (name: string, mimeType: string): string => {
  if (
    !SERVED_MEDIA.test(mimeType) ||
    inferFileFormat({ fileName: name, mimeType })
  ) {
    return name;
  }
  const served = inferFileFormat({ fileName: FALLBACK_NAME, mimeType });
  if (!served) {
    return name;
  }
  const subtype = mimeType.split(";")[0].split("/")[1].trim().toLowerCase();
  const extension = [served.extension, subtype].find(namesFormat);
  const stem = splitExtension(name)[0] || FALLBACK_NAME;
  return extension ? `${stem}.${extension}` : stem;
};

/** Shortens the name to Teak's limit, keeping its extension. */
const fitLength = (name: string): string => {
  if (name.length <= MAX_FILE_NAME_LENGTH) {
    return name;
  }
  const [stem, extension] = splitExtension(name);
  // An "extension" this long is part of the name.
  const suffix = extension.length <= 20 ? extension : "";
  const room = MAX_FILE_NAME_LENGTH - suffix.length;
  return `${(suffix ? stem : name)
    .slice(0, room)
    // Half of a surrogate pair cut in two.
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd()}${suffix}`;
};

/**
 * The name to save a downloaded file under: the one the site gives, else the
 * end of its address, in a form Teak accepts.
 */
export const assetFileName = ({
  assetUrl,
  disposition,
  mimeType,
}: {
  assetUrl: string;
  disposition: string | null;
  mimeType: string;
}): string => {
  const name =
    baseName(headerName(disposition ?? "") ?? "") ??
    baseName(new URL(assetUrl).pathname) ??
    FALLBACK_NAME;
  return fitLength(matchServedType(fitLength(name), mimeType));
};
