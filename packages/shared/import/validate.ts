import { Data, Result } from "effect";
import { truncateCardTitle } from "../cardTitle";
import { MAX_IMPORT_CARDS, MAX_IMPORT_FILE_BYTES } from "../files/limits";
import {
  explainInvalidFolderName,
  MAX_FOLDERS_PER_CARD,
  normalizeFolderName,
} from "../folders";
import {
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "../highlights/constants";
import { IMPORT_SOURCES } from "../importSources";
import { checkMarkdownContent, type MarkdownContentError } from "../markdown";
import { sanitizeExternalUrl } from "../utils/safeUrl";
import type { ImportMode } from "./constants";

export const IMPORT_CARD_TYPES = [
  "text",
  "link",
  "image",
  "video",
  "audio",
  "document",
  "palette",
  "quote",
] as const;

export type ImportCardType = (typeof IMPORT_CARD_TYPES)[number];

export interface ImportFileInput {
  duration?: number;
  fileName: string;
  fileSize?: number;
  height?: number;
  mimeType?: string;
  path: string;
  width?: number;
}

export interface ImportHighlightInput {
  note?: string;
  quote: string;
}

export interface ImportCardInput {
  colors?: Array<{ hex: string; name?: string }>;
  completedAt?: number;
  content: string;
  createdAt?: number;
  file?: ImportFileInput;
  folders?: string[];
  highlights?: ImportHighlightInput[];
  isArchived?: boolean;
  isFavorited?: boolean;
  metadataTitle?: string;
  notes?: string;
  pinPosition?: number;
  savedAt?: number;
  tags?: string[];
  type: ImportCardType;
  url?: string;
}

/** Something in an import Teak can't take, in words for the person importing. */
export class ImportRefused extends Data.TaggedError("ImportRefused")<{
  readonly message: string;
}> {}

const refuse = (message: string) => Result.fail(new ImportRefused({ message }));

const FILE_TYPES = new Set<ImportCardType>([
  "image",
  "video",
  "audio",
  "document",
]);

export function isSafeArchivePath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path.includes("\0")
  ) {
    return false;
  }
  const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
  const segments = normalized.split("/");
  return !segments.some((segment) => segment === ".." || segment === "");
}

export function parseImportedTimestamp(value: unknown): number | undefined {
  const candidate =
    typeof value === "object" && value !== null && "epochMs" in value
      ? (value as { epochMs?: unknown }).epochMs
      : value;
  const timestamp =
    typeof candidate === "string" ? Date.parse(candidate) : candidate;
  if (
    typeof timestamp !== "number" ||
    !Number.isFinite(timestamp) ||
    timestamp < 0 ||
    timestamp > Date.now() + 5 * 60 * 1000
  ) {
    return;
  }
  return Math.floor(timestamp);
}

export function mimeMatchesType(type: ImportCardType, mime: string): boolean {
  if (type === "image") {
    return mime.startsWith("image/");
  }
  if (type === "video") {
    return mime.startsWith("video/");
  }
  if (type === "audio") {
    return mime.startsWith("audio/");
  }
  if (type !== "document") {
    return false;
  }
  return (
    mime === "application/pdf" ||
    mime.startsWith("text/") ||
    mime === "application/msword" ||
    mime.startsWith("application/vnd.openxmlformats-officedocument")
  );
}

function validNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

const importFolderNames = (
  raw: unknown
): Result.Result<string[] | undefined, ImportRefused> => {
  if (raw === undefined || raw === null) {
    return Result.succeed(undefined);
  }
  if (!Array.isArray(raw)) {
    return refuse("Card folders are invalid");
  }
  const names: string[] = [];
  const keys = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string" || explainInvalidFolderName(value)) {
      continue;
    }
    const name = normalizeFolderName(value);
    const key = name.toLowerCase();
    if (keys.has(key)) {
      continue;
    }
    keys.add(key);
    names.push(name);
    if (names.length === MAX_FOLDERS_PER_CARD) {
      break;
    }
  }
  return Result.succeed(names.length ? names : undefined);
};

const clipHighlightText = (text: string, max: number): string => {
  const trimmed = text.trim();
  return highlightLength(trimmed) > max
    ? Array.from(trimmed).slice(0, max).join("").trim()
    : trimmed;
};

/**
 * A link's highlights: at most 200, each a quote of at most 5,000 characters
 * with a note of at most 2,000, longer ones cut to fit. Empty quotes are
 * skipped.
 */
export const checkImportHighlights = (
  raw: unknown
): Result.Result<ImportHighlightInput[] | undefined, ImportRefused> => {
  if (raw === undefined || raw === null) {
    return Result.succeed(undefined);
  }
  if (!Array.isArray(raw) || raw.length > MAX_HIGHLIGHTS_PER_CARD) {
    return refuse("Card highlights are invalid");
  }
  const highlights: ImportHighlightInput[] = [];
  for (const value of raw) {
    const entry =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : null;
    if (
      typeof entry?.quote !== "string" ||
      (entry.note !== undefined &&
        entry.note !== null &&
        typeof entry.note !== "string")
    ) {
      return refuse("Card highlights are invalid");
    }
    const quote = clipHighlightText(entry.quote, MAX_HIGHLIGHT_QUOTE_CHARS);
    const note =
      typeof entry.note === "string"
        ? clipHighlightText(entry.note, MAX_HIGHLIGHT_NOTE_CHARS)
        : "";
    if (quote) {
      highlights.push(note ? { quote, note } : { quote });
    }
  }
  return Result.succeed(highlights.length ? highlights : undefined);
};

/** `checkImportHighlights` for code that isn't an Effect: throws the refusal. */
export const importHighlights = (
  raw: unknown
): ImportHighlightInput[] | undefined =>
  Result.getOrThrow(checkImportHighlights(raw));

function importTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return;
  }
  return truncateCardTitle(raw) || undefined;
}

const importFile = (
  type: ImportCardType,
  raw: unknown
): Result.Result<ImportFileInput | undefined, ImportRefused> => {
  if (raw === undefined) {
    return FILE_TYPES.has(type)
      ? refuse("File card is missing its local file")
      : Result.succeed(undefined);
  }
  if (!(FILE_TYPES.has(type) && raw) || typeof raw !== "object") {
    return refuse("File metadata does not match the card type");
  }
  const file = raw as Record<string, unknown>;
  const path = typeof file.path === "string" ? file.path : "";
  const fileName = typeof file.fileName === "string" ? file.fileName : "";
  const fileSize = validNumber(file.fileSize);
  const mimeType =
    typeof file.mimeType === "string" ? file.mimeType : undefined;
  if (!(path.startsWith("files/") && isSafeArchivePath(path))) {
    return refuse("File path must be a safe path under files/");
  }
  if (!fileName || fileName.length > 255) {
    return refuse("Filename is invalid");
  }
  if (fileSize !== undefined && fileSize > MAX_IMPORT_FILE_BYTES) {
    return refuse("File exceeds the 20 MiB limit");
  }
  if (!(mimeType && mimeMatchesType(type, mimeType))) {
    return refuse("File MIME type does not match the card type");
  }
  return Result.succeed({
    path,
    fileName,
    fileSize,
    mimeType,
    duration: validNumber(file.duration),
    width: validNumber(file.width),
    height: validNumber(file.height),
  });
};

export const checkImportCard = (
  raw: unknown
): Result.Result<ImportCardInput, ImportRefused | MarkdownContentError> =>
  Result.gen(function* () {
    if (!raw || typeof raw !== "object") {
      return yield* refuse("Card must be an object");
    }
    const value = raw as Record<string, unknown>;
    if (!IMPORT_CARD_TYPES.includes(value.type as ImportCardType)) {
      return yield* refuse("Unsupported card type");
    }
    const type = value.type as ImportCardType;
    const content = typeof value.content === "string" ? value.content : "";
    if (type === "text") {
      yield* checkMarkdownContent(content);
    } else if (content.length > 100_000) {
      return yield* refuse("Card content is too long");
    }
    const notes = typeof value.notes === "string" ? value.notes : undefined;
    if (notes && notes.length > 100_000) {
      return yield* refuse("Card notes are too long");
    }
    const rawTags = value.tags;
    if (
      rawTags !== undefined &&
      (!Array.isArray(rawTags) ||
        rawTags.length > 50 ||
        rawTags.some(
          (tag) => typeof tag !== "string" || !tag.trim() || tag.length > 64
        ))
    ) {
      return yield* refuse("Card tags are invalid");
    }
    const rawUrl = typeof value.url === "string" ? value.url : undefined;
    const url = sanitizeExternalUrl(rawUrl);
    if (rawUrl?.trim() && !url) {
      return yield* refuse("Card URL is unsafe");
    }
    const rawColors = value.colors;
    if (
      rawColors !== undefined &&
      (!Array.isArray(rawColors) ||
        rawColors.length > 32 ||
        rawColors.some(
          (color) =>
            !color ||
            typeof color !== "object" ||
            typeof (color as { hex?: unknown }).hex !== "string" ||
            !/^#[0-9a-f]{6}$/i.test((color as { hex: string }).hex)
        ))
    ) {
      return yield* refuse("Card colors are invalid");
    }

    const file = yield* importFile(type, value.file);
    const folders = yield* importFolderNames(value.folders);
    const highlights =
      type === "link"
        ? yield* checkImportHighlights(value.highlights)
        : undefined;

    return {
      type,
      content,
      url,
      tags: Array.isArray(rawTags)
        ? [...new Set(rawTags.map((tag) => String(tag).trim()))]
        : undefined,
      notes,
      isFavorited: value.isFavorited === true,
      isArchived: value.isArchived === true ? true : undefined,
      ...(value.isPinned === true &&
      value.isArchived !== true &&
      typeof value.pinPosition === "number" &&
      Number.isFinite(value.pinPosition)
        ? { pinPosition: value.pinPosition }
        : {}),
      metadataTitle: importTitle(value.metadataTitle),
      folders,
      highlights,
      // Only the fields a stored color takes, so one color with an extra or
      // `null` field can't make the backend refuse the whole staged batch.
      colors: Array.isArray(rawColors)
        ? (rawColors as Array<{ hex: string; name?: unknown }>).map(
            ({ hex, name }) =>
              typeof name === "string" ? { hex, name } : { hex }
          )
        : undefined,
      createdAt: parseImportedTimestamp(value.createdAt),
      savedAt: parseImportedTimestamp(value.savedAt),
      completedAt:
        type === "link" ? parseImportedTimestamp(value.completedAt) : undefined,
      file,
    };
  });

/** `checkImportCard` for code that isn't an Effect: throws the refusal. */
export const validateImportCard = (raw: unknown): ImportCardInput =>
  Result.getOrThrow(checkImportCard(raw));

export const checkImportCardCount = (
  count: number,
  mode: ImportMode
): Result.Result<void, ImportRefused> => {
  if (count <= MAX_IMPORT_CARDS) {
    return Result.void;
  }
  const limit = MAX_IMPORT_CARDS.toLocaleString("en-US");
  if (mode === "bookmarks") {
    return refuse(`Bookmark file exceeds ${limit} bookmarks`);
  }
  if (mode === "archive") {
    return refuse(`Archive exceeds ${limit} cards`);
  }
  return refuse(`${IMPORT_SOURCES[mode].title} file exceeds ${limit} items`);
};

/** `checkImportCardCount` for code that isn't an Effect: throws the refusal. */
export const assertImportCardCount = (count: number, mode: ImportMode): void =>
  Result.getOrThrow(checkImportCardCount(count, mode));
