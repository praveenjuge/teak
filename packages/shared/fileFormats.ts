import { Data, Result } from "effect";
import type { CardType } from "./constants";
import { type FileKind, MAX_FILE_SIZE } from "./fileKinds";
import { GENERIC_MEDIA_TYPES, normalizeMediaType } from "./files/mediaTypes";

export {
  FILE_KINDS,
  type FileKind,
  type FilePreviewFacts,
  MAX_FILE_SIZE,
} from "./fileKinds";

export const FILE_PREVIEW_KINDS = [
  "archive",
  "audio",
  "facts",
  "image",
  "markdown",
  "motion",
  "office",
  "pdf",
  "source",
] as const;

export type FilePreviewKind = (typeof FILE_PREVIEW_KINDS)[number];

export interface FileFormat {
  cardType: Extract<
    CardType,
    "audio" | "document" | "image" | "text" | "video"
  >;
  extension: string;
  id: string;
  kind: FileKind;
  language?: string;
  mimeType: string;
  mimeTypes: readonly string[];
  preview: FilePreviewKind;
}

interface FileFormatDefinition extends FileFormat {
  fileNames?: readonly string[];
  suffixes: readonly string[];
}

export const MAX_FILE_NAME_LENGTH = 240;

export const GENERIC_MIME_TYPES: ReadonlySet<string> = GENERIC_MEDIA_TYPES;

export const isGenericMimeType = (
  mimeType: string | null | undefined
): boolean => GENERIC_MIME_TYPES.has(normalizeMimeType(mimeType));

const MIME_TYPE_REGEX = /^[\w.+-]+\/[\w.+-]+$/u;
const hasControlCharacter = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });

const defineFormat = (
  definition: Omit<FileFormatDefinition, "mimeType"> & {
    mimeType?: string;
  }
): FileFormatDefinition => ({
  ...definition,
  mimeType: definition.mimeType ?? definition.mimeTypes[0] ?? "",
});

// `mimeTypes` lists every name browsers and systems give a format, not only
// the registered one: macOS calls a WAV file `audio/vnd.wave`, and Windows an
// AVI file `video/avi`. A name no format has is ignored and the file's name
// decides; one that only another format has refuses the file.
export const FILE_FORMATS = [
  defineFormat({
    id: "design-tokens",
    suffixes: ["tokens.json"],
    cardType: "document",
    extension: "tokens.json",
    kind: "tokens",
    language: "json",
    mimeTypes: ["application/json", "text/json", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "tailwind-config",
    fileNames: ["tailwind.config.js"],
    suffixes: [],
    cardType: "document",
    extension: "tailwind.config.js",
    kind: "source",
    language: "javascript",
    mimeTypes: [
      "application/javascript",
      "text/javascript",
      "application/x-javascript",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "css-variables",
    fileNames: ["theme.css", "variables.css"],
    suffixes: [],
    cardType: "document",
    extension: "css",
    kind: "tokens",
    language: "css",
    mimeTypes: ["text/css", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "json",
    suffixes: ["json"],
    cardType: "document",
    extension: "json",
    kind: "source",
    language: "json",
    mimeTypes: ["application/json", "text/json", "application/ld+json"],
    preview: "source",
  }),
  defineFormat({
    id: "yaml",
    suffixes: ["yaml", "yml"],
    cardType: "document",
    extension: "yaml",
    kind: "source",
    language: "yaml",
    mimeTypes: [
      "application/yaml",
      "application/x-yaml",
      "text/yaml",
      "text/x-yaml",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "javascript",
    suffixes: ["js", "mjs", "cjs"],
    cardType: "document",
    extension: "js",
    kind: "source",
    language: "javascript",
    mimeTypes: [
      "text/javascript",
      "application/javascript",
      "application/x-javascript",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "typescript",
    suffixes: ["ts", "mts", "cts"],
    cardType: "document",
    extension: "ts",
    kind: "source",
    language: "typescript",
    // Browsers call a `.ts` file `video/mp2t`, which no format has.
    mimeTypes: [
      "text/typescript",
      "application/typescript",
      "application/x-typescript",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "tsx",
    suffixes: ["tsx"],
    cardType: "document",
    extension: "tsx",
    kind: "source",
    language: "tsx",
    mimeTypes: [
      "text/tsx",
      "text/typescript",
      "application/typescript",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "jsx",
    suffixes: ["jsx"],
    cardType: "document",
    extension: "jsx",
    kind: "source",
    language: "jsx",
    mimeTypes: [
      "text/jsx",
      "text/javascript",
      "application/javascript",
      "text/plain",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "vue",
    suffixes: ["vue"],
    cardType: "document",
    extension: "vue",
    kind: "source",
    language: "markup",
    mimeTypes: ["text/x-vue", "application/x-vue", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "svelte",
    suffixes: ["svelte"],
    cardType: "document",
    extension: "svelte",
    kind: "source",
    language: "markup",
    mimeTypes: ["text/x-svelte", "application/x-svelte", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "html",
    suffixes: ["html", "htm"],
    cardType: "document",
    extension: "html",
    kind: "source",
    language: "markup",
    mimeTypes: ["text/html", "application/xhtml+xml", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "css",
    suffixes: ["css"],
    cardType: "document",
    extension: "css",
    kind: "source",
    language: "css",
    mimeTypes: ["text/css", "text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "markdown",
    suffixes: ["md", "markdown"],
    cardType: "text",
    extension: "md",
    kind: "markdown",
    language: "markdown",
    mimeTypes: ["text/markdown", "text/x-markdown", "text/plain"],
    preview: "markdown",
  }),
  defineFormat({
    id: "mdx",
    suffixes: ["mdx"],
    cardType: "document",
    extension: "mdx",
    kind: "markdown",
    language: "mdx",
    mimeTypes: ["text/mdx", "text/x-mdx", "text/markdown", "text/plain"],
    preview: "markdown",
  }),
  defineFormat({
    id: "text",
    suffixes: ["txt"],
    cardType: "document",
    extension: "txt",
    kind: "text",
    language: "text",
    mimeTypes: ["text/plain"],
    preview: "source",
  }),
  defineFormat({
    id: "rtf",
    suffixes: ["rtf"],
    cardType: "document",
    extension: "rtf",
    kind: "text",
    language: "text",
    mimeTypes: ["application/rtf", "text/rtf"],
    preview: "source",
  }),
  defineFormat({
    id: "pdf",
    suffixes: ["pdf"],
    cardType: "document",
    extension: "pdf",
    kind: "pdf",
    mimeTypes: ["application/pdf"],
    preview: "pdf",
  }),
  defineFormat({
    id: "word",
    suffixes: ["docx"],
    cardType: "document",
    extension: "docx",
    kind: "office",
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    preview: "office",
  }),
  defineFormat({
    id: "word-legacy",
    suffixes: ["doc"],
    cardType: "document",
    extension: "doc",
    kind: "office",
    mimeTypes: ["application/msword"],
    preview: "facts",
  }),
  defineFormat({
    id: "powerpoint",
    suffixes: ["pptx"],
    cardType: "document",
    extension: "pptx",
    kind: "office",
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
    preview: "office",
  }),
  defineFormat({
    id: "powerpoint-legacy",
    suffixes: ["ppt"],
    cardType: "document",
    extension: "ppt",
    kind: "office",
    mimeTypes: ["application/vnd.ms-powerpoint"],
    preview: "facts",
  }),
  defineFormat({
    id: "excel",
    suffixes: ["xlsx"],
    cardType: "document",
    extension: "xlsx",
    kind: "office",
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    preview: "office",
  }),
  defineFormat({
    id: "excel-legacy",
    suffixes: ["xls"],
    cardType: "document",
    extension: "xls",
    kind: "office",
    mimeTypes: ["application/vnd.ms-excel"],
    preview: "facts",
  }),
  defineFormat({
    id: "csv",
    suffixes: ["csv"],
    cardType: "document",
    extension: "csv",
    kind: "text",
    language: "csv",
    mimeTypes: [
      "text/csv",
      "application/csv",
      "text/plain",
      "application/vnd.ms-excel",
    ],
    preview: "source",
  }),
  defineFormat({
    id: "zip",
    suffixes: ["zip"],
    cardType: "document",
    extension: "zip",
    kind: "archive",
    mimeTypes: ["application/zip", "application/x-zip-compressed"],
    preview: "archive",
  }),
  defineFormat({
    id: "figma",
    suffixes: ["fig"],
    cardType: "document",
    extension: "fig",
    kind: "design",
    mimeTypes: ["application/x-figma", "application/figma"],
    mimeType: "application/octet-stream",
    preview: "facts",
  }),
  defineFormat({
    id: "pages",
    suffixes: ["pages"],
    cardType: "document",
    extension: "pages",
    kind: "office",
    mimeTypes: ["application/vnd.apple.pages"],
    preview: "facts",
  }),
  defineFormat({
    id: "numbers",
    suffixes: ["numbers"],
    cardType: "document",
    extension: "numbers",
    kind: "office",
    mimeTypes: ["application/vnd.apple.numbers"],
    preview: "facts",
  }),
  defineFormat({
    id: "gif",
    suffixes: ["gif"],
    cardType: "video",
    extension: "gif",
    kind: "motion",
    mimeTypes: ["image/gif"],
    preview: "motion",
  }),
  defineFormat({
    id: "webm",
    suffixes: ["webm"],
    cardType: "video",
    extension: "webm",
    kind: "motion",
    mimeTypes: ["video/webm"],
    preview: "motion",
  }),
  defineFormat({
    id: "webm-audio",
    suffixes: ["webm"],
    cardType: "audio",
    extension: "webm",
    kind: "audio",
    mimeTypes: ["audio/webm"],
    preview: "audio",
  }),
  defineFormat({
    id: "mp4",
    suffixes: ["mp4"],
    cardType: "video",
    extension: "mp4",
    kind: "motion",
    mimeTypes: ["video/mp4", "application/mp4"],
    preview: "motion",
  }),
  defineFormat({
    id: "quicktime",
    suffixes: ["mov", "m4v"],
    cardType: "video",
    extension: "mov",
    kind: "motion",
    // Android and Linux call an M4V file an MP4.
    mimeTypes: ["video/quicktime", "video/x-m4v", "video/mp4"],
    preview: "motion",
  }),
  defineFormat({
    id: "video",
    suffixes: ["mkv", "avi", "mpeg", "mpg", "wmv"],
    cardType: "video",
    extension: "video",
    kind: "motion",
    mimeTypes: [
      "video/x-matroska",
      "video/x-msvideo",
      "video/mpeg",
      "video/x-ms-wmv",
      "video/avi",
      "video/msvideo",
      "video/matroska",
      "video/vnd.avi",
    ],
    preview: "motion",
  }),
  defineFormat({
    id: "png",
    suffixes: ["png"],
    cardType: "image",
    extension: "png",
    kind: "image",
    mimeTypes: ["image/png"],
    preview: "image",
  }),
  defineFormat({
    id: "jpeg",
    suffixes: ["jpg", "jpeg"],
    cardType: "image",
    extension: "jpg",
    kind: "image",
    mimeTypes: ["image/jpeg", "image/jpg", "image/pjpeg"],
    preview: "image",
  }),
  defineFormat({
    id: "webp",
    suffixes: ["webp"],
    cardType: "image",
    extension: "webp",
    kind: "image",
    mimeTypes: ["image/webp"],
    preview: "image",
  }),
  defineFormat({
    id: "avif",
    suffixes: ["avif"],
    cardType: "image",
    extension: "avif",
    kind: "image",
    mimeTypes: ["image/avif"],
    preview: "image",
  }),
  defineFormat({
    id: "svg",
    suffixes: ["svg"],
    cardType: "image",
    extension: "svg",
    kind: "image",
    language: "markup",
    mimeTypes: ["image/svg+xml", "application/xml", "text/xml"],
    preview: "image",
  }),
  defineFormat({
    id: "heic",
    suffixes: ["heic", "heif"],
    cardType: "image",
    extension: "heic",
    kind: "image",
    mimeTypes: ["image/heic", "image/heif", "image/heic-sequence"],
    preview: "image",
  }),
  defineFormat({
    id: "bitmap",
    suffixes: ["bmp", "tif", "tiff"],
    cardType: "image",
    extension: "image",
    kind: "image",
    mimeTypes: ["image/bmp", "image/tiff", "image/x-ms-bmp", "image/x-bmp"],
    preview: "image",
  }),
  defineFormat({
    id: "mpeg-audio",
    suffixes: ["mp3"],
    cardType: "audio",
    extension: "mp3",
    kind: "audio",
    mimeTypes: ["audio/mpeg", "audio/mp3"],
    preview: "audio",
  }),
  defineFormat({
    id: "wave-audio",
    suffixes: ["wav"],
    cardType: "audio",
    extension: "wav",
    kind: "audio",
    mimeTypes: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
    preview: "audio",
  }),
  defineFormat({
    id: "mp4-audio",
    suffixes: ["m4a", "mp4"],
    cardType: "audio",
    extension: "m4a",
    kind: "audio",
    // Android calls an M4A file `audio/mpeg`.
    mimeTypes: ["audio/mp4", "audio/x-m4a", "audio/m4a", "audio/mpeg"],
    preview: "audio",
  }),
  defineFormat({
    id: "aac-audio",
    suffixes: ["aac"],
    cardType: "audio",
    extension: "aac",
    kind: "audio",
    mimeTypes: ["audio/aac", "audio/x-aac", "audio/vnd.dlna.adts"],
    preview: "audio",
  }),
  defineFormat({
    id: "other-audio",
    suffixes: ["flac", "ogg", "oga", "opus"],
    cardType: "audio",
    extension: "audio",
    kind: "audio",
    mimeTypes: [
      "audio/flac",
      "audio/ogg",
      "audio/opus",
      "audio/x-flac",
      "audio/x-opus+ogg",
    ],
    preview: "audio",
  }),
] as const satisfies readonly FileFormatDefinition[];

export type FileFormatId = (typeof FILE_FORMATS)[number]["id"];

export const FILE_VALIDATION_MESSAGES = {
  INVALID_FILE_SIZE: "fileSize must be a positive number",
  MIME_MISMATCH: "File extension does not match the provided MIME type",
  UNSUPPORTED_FILE_TYPE: "Unsupported file type",
} as const;

export class FileFormatValidationError extends Data.TaggedError(
  "FileFormatValidationError"
)<{
  readonly code:
    | "FILE_TOO_LARGE"
    | "INVALID_FILE_NAME"
    | "INVALID_FILE_SIZE"
    | "INVALID_MIME_TYPE"
    | "MIME_MISMATCH"
    | "UNSUPPORTED_FILE_TYPE";
  readonly message: string;
}> {
  constructor(code: FileFormatValidationError["code"], message: string) {
    super({ code, message });
  }
}

type Checked<A> = Result.Result<A, FileFormatValidationError>;

const refuse = (code: FileFormatValidationError["code"], message: string) =>
  Result.fail(new FileFormatValidationError(code, message));

export type FileUploadErrorCode =
  | "FILE_TOO_LARGE"
  | "INVALID_INPUT"
  | "TYPE_MISMATCH";

export const fileUploadErrorCode = (
  error: FileFormatValidationError
): FileUploadErrorCode => {
  if (error.code === "MIME_MISMATCH") {
    return "TYPE_MISMATCH";
  }
  if (error.code === "FILE_TOO_LARGE") {
    return "FILE_TOO_LARGE";
  }
  return "INVALID_INPUT";
};

export const normalizeMimeType: (
  mimeType: string | null | undefined
) => string = normalizeMediaType;

const normalizedFileName = (fileName: string): string | null => {
  if (typeof fileName !== "string") {
    return null;
  }
  const normalized = fileName.trim();
  if (
    !normalized ||
    normalized.length > MAX_FILE_NAME_LENGTH ||
    normalized === "." ||
    normalized === ".." ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    hasControlCharacter(normalized)
  ) {
    return null;
  }
  return normalized;
};

export const checkFileName = (fileName: string): Checked<string> => {
  const normalized = normalizedFileName(fileName);
  return normalized
    ? Result.succeed(normalized)
    : refuse(
        "INVALID_FILE_NAME",
        `fileName must be 1-${MAX_FILE_NAME_LENGTH} safe characters without path separators`
      );
};

/** `checkFileName` for code that isn't an Effect: throws the refusal. */
export const validateFileName = (fileName: string): string =>
  Result.getOrThrow(checkFileName(fileName));

const matchesFileName = (
  definition: FileFormatDefinition,
  lowerFileName: string
): boolean => {
  if (definition.fileNames?.includes(lowerFileName)) {
    return true;
  }
  return definition.suffixes.some(
    (suffix) => lowerFileName === suffix || lowerFileName.endsWith(`.${suffix}`)
  );
};

const findFormatByFileName = (
  fileName: string,
  mimeType: string
): FileFormatDefinition | undefined => {
  const lowerFileName = fileName.toLowerCase();
  const matches = FILE_FORMATS.filter((definition) =>
    matchesFileName(definition, lowerFileName)
  );
  if (matches.length === 0) {
    return undefined;
  }
  const primary = matches[0];
  if (
    !mimeType ||
    GENERIC_MIME_TYPES.has(mimeType) ||
    primary.mimeTypes.includes(mimeType)
  ) {
    return primary;
  }
  return (
    matches.find((definition) => definition.mimeTypes.includes(mimeType)) ??
    primary
  );
};

/** The formats a type alone can mean: not `theme.css`, which only a name can. */
const FORMATS_BY_MIME: readonly FileFormatDefinition[] = FILE_FORMATS.filter(
  ({ suffixes }) => suffixes.some((suffix) => !suffix.includes("."))
);

/** The format a type belongs to first of all: `text/plain` is text, not code. */
const findFormatByMime = (
  mimeType: string,
  formats = FORMATS_BY_MIME
): FileFormatDefinition | undefined =>
  formats.find((definition) => definition.mimeType === mimeType) ??
  formats.find((definition) => definition.mimeTypes.includes(mimeType));

/**
 * Whether a type says anything about a file. Systems name types from the
 * file's extension, each in its own way (Linux calls a Figma file
 * `application/x-xfig`), so a type no format here has is no reason to doubt
 * the name.
 */
const isTellingType = (mimeType: string): boolean =>
  !GENERIC_MIME_TYPES.has(mimeType) && findFormatByMime(mimeType) !== undefined;

/** The type to keep for a file: what it was sent as, if its format has it. */
export const mimeTypeForFormat = (
  format: Pick<FileFormat, "mimeType" | "mimeTypes">,
  mimeType: string | null | undefined
): string => {
  const normalized = normalizeMimeType(mimeType);
  return format.mimeTypes.includes(normalized) ? normalized : format.mimeType;
};

const publicFormat = (definition: FileFormatDefinition): FileFormat => ({
  cardType: definition.cardType,
  extension: definition.extension,
  id: definition.id,
  kind: definition.kind,
  language: definition.language,
  mimeType: definition.mimeType,
  mimeTypes: definition.mimeTypes,
  preview: definition.preview,
});

const publicMimeOnlyFormat = (definition: FileFormatDefinition): FileFormat => {
  const format = publicFormat(definition);
  return definition.id === "markdown"
    ? { ...format, cardType: "document" }
    : format;
};

export const inferFileFormat = (input: {
  fileName: string;
  mimeType?: string | null;
}): FileFormat | null => {
  const fileName = normalizedFileName(input.fileName);
  if (!fileName) {
    return null;
  }

  const mimeType = normalizeMimeType(input.mimeType);
  const byFileName = findFormatByFileName(fileName, mimeType);

  if (byFileName) {
    if (byFileName.mimeTypes.includes(mimeType) || !isTellingType(mimeType)) {
      return publicFormat(byFileName);
    }
    return null;
  }

  if (GENERIC_MIME_TYPES.has(mimeType)) {
    return null;
  }

  const byMime = findFormatByMime(mimeType);
  return byMime ? publicMimeOnlyFormat(byMime) : null;
};

export interface FileFormatInput {
  fileName: string;
  mimeType?: string | null;
}

const formatOf = (fileName: string, mimeType: string): Checked<FileFormat> => {
  if (mimeType && !MIME_TYPE_REGEX.test(mimeType)) {
    return refuse("INVALID_MIME_TYPE", "mimeType must be a valid media type");
  }

  const byFileName = findFormatByFileName(fileName, mimeType);
  if (!byFileName) {
    const byMime =
      GENERIC_MIME_TYPES.has(mimeType) || !mimeType
        ? undefined
        : findFormatByMime(mimeType);
    return byMime
      ? Result.succeed(publicMimeOnlyFormat(byMime))
      : refuse(
          "UNSUPPORTED_FILE_TYPE",
          FILE_VALIDATION_MESSAGES.UNSUPPORTED_FILE_TYPE
        );
  }

  if (!byFileName.mimeTypes.includes(mimeType) && isTellingType(mimeType)) {
    return refuse("MIME_MISMATCH", FILE_VALIDATION_MESSAGES.MIME_MISMATCH);
  }

  return Result.succeed(publicFormat(byFileName));
};

export const checkFileFormat = (input: FileFormatInput): Checked<FileFormat> =>
  Result.flatMap(checkFileName(input.fileName), (fileName) =>
    formatOf(fileName, normalizeMimeType(input.mimeType))
  );

/** `checkFileFormat` for code that isn't an Effect: throws the refusal. */
export const validateFileFormat = (input: FileFormatInput): FileFormat =>
  Result.getOrThrow(checkFileFormat(input));

export interface UploadFileInput extends FileFormatInput {
  fileSize: number;
}

export interface CheckedUploadFile {
  fileName: string;
  format: FileFormat;
  mimeType: string;
}

export const checkUploadFile = (
  input: UploadFileInput
): Checked<CheckedUploadFile> => {
  if (!(Number.isFinite(input.fileSize) && input.fileSize > 0)) {
    return refuse(
      "INVALID_FILE_SIZE",
      FILE_VALIDATION_MESSAGES.INVALID_FILE_SIZE
    );
  }
  if (input.fileSize > MAX_FILE_SIZE) {
    return refuse(
      "FILE_TOO_LARGE",
      `fileSize must not exceed ${MAX_FILE_SIZE} bytes`
    );
  }
  const mimeType = normalizeMimeType(input.mimeType);
  return Result.flatMap(checkFileName(input.fileName), (fileName) =>
    Result.map(formatOf(fileName, mimeType), (format) => ({
      fileName,
      format,
      mimeType: mimeTypeForFormat(format, mimeType),
    }))
  );
};

/** `checkUploadFile` for code that isn't an Effect: throws the refusal. */
export const validateUploadFile = (input: UploadFileInput): CheckedUploadFile =>
  Result.getOrThrow(checkUploadFile(input));

export const mimeTypeForFileName = (fileName: string): string =>
  inferFileFormat({ fileName })?.mimeType ?? "application/octet-stream";

export const extensionForMimeType = (
  mimeType: string | null | undefined
): string | undefined => {
  const normalized = normalizeMimeType(mimeType);
  if (GENERIC_MIME_TYPES.has(normalized)) {
    return;
  }
  return findFormatByMime(
    normalized,
    FORMATS_BY_MIME.filter(({ extension, suffixes }) =>
      suffixes.includes(extension)
    )
  )?.extension;
};
