import { cutText } from "@teak/shared/text/cutText";
import { isHiddenTagList } from "@teak/shared/cards/tags";
import {
  APP_NAME,
  EXPORT_RETENTION_MS,
  EXPORT_VERSION,
  FILES_DIR,
  SCHEMA_VERSION,
} from "./constants";

export interface ExportableCard {
  aiLanguage?: string;
  aiSummary?: string;
  aiTags?: string[];
  colors?: {
    hex: string;
    name?: string;
    rgb?: { r: number; g: number; b: number };
    hsl?: { h: number; s: number; l: number };
  }[];
  completedAt?: number;
  content?: string;
  createdAt: number;
  deletedAt?: number;
  fileKey?: string;
  fileMetadata?: {
    fileSize?: number;
    fileName?: string;
    mimeType?: string;
    duration?: number;
    width?: number;
    height?: number;
    recordingTimestamp?: number;
  };
  folderIds?: string[];
  hasHighlights?: boolean;
  highlights?: {
    anchored: boolean;
    createdAt: number;
    note?: string;
    quote: string;
  }[];
  id: string;
  isArchived?: boolean;
  isDeleted?: boolean;
  isFavorited?: boolean;
  isHidden?: boolean;
  metadataTitle?: string;
  notes?: string;
  pinPosition?: number;
  savedAt?: number;
  sourceTitle?: string;
  sourceUrl?: string;
  tags?: string[];
  type: string;
  updatedAt: number;
  url?: string;
}

export interface DualTimestamp {
  epochMs: number;
  iso: string;
}

export interface SerializedCardFile {
  duration?: number;
  fileName: string;
  fileSize?: number;
  height?: number;
  mimeType?: string;
  path: string;
  width?: number;
}

export interface SerializedHighlight {
  anchored: boolean;
  createdAt: DualTimestamp;
  note?: string;
  quote: string;
}

export interface SerializedCard {
  aiLanguage?: string;
  aiSummary?: string;
  aiTags: string[];
  colors?: { hex: string; name?: string }[];
  completedAt?: DualTimestamp;
  content: string;
  createdAt: DualTimestamp;
  file?: SerializedCardFile;
  folders: string[];
  /**
   * Passages highlighted in a link's article, oldest first, each with its
   * note. `anchored` is false for one never found in the saved article. An
   * import brings them back and finds them in the article again.
   */
  highlights?: SerializedHighlight[];
  id: string;
  isArchived: boolean;
  isFavorited: boolean;
  isHidden: boolean;
  isPinned: boolean;
  metadataTitle?: string;
  notes?: string;
  pinPosition?: number;
  savedAt: DualTimestamp;
  sourceTitle?: string;
  sourceUrl?: string;
  tags: string[];
  type: string;
  updatedAt: DualTimestamp;
  url?: string;
}

export function isActiveCard(card: { isDeleted?: boolean }): boolean {
  return card.isDeleted !== true;
}

export function toDualTimestamp(epochMs: number): DualTimestamp {
  return {
    iso: new Date(epochMs).toISOString(),
    epochMs,
  };
}

const MAX_FILENAME_LENGTH = 120;
const MAX_EXTENSION_LENGTH = 16;

const cleanFilenamePart = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-");

export function sanitizeFilename(rawName: string | undefined): string {
  const fallback = "file";
  if (!rawName) {
    return fallback;
  }
  const base = rawName.split(/[/\\]/).pop() ?? rawName;
  const dot = base.lastIndexOf(".");
  const extension =
    dot > 0
      ? cutText(
          cleanFilenamePart(base.slice(dot + 1)).replace(/[^a-zA-Z0-9]/g, ""),
          MAX_EXTENSION_LENGTH
        )
      : "";
  const suffix = extension ? `.${extension}` : "";
  const stem = cleanFilenamePart(suffix ? base.slice(0, dot) : base)
    .replace(/^[.-]+/, "")
    .slice(0, MAX_FILENAME_LENGTH - suffix.length);
  const trimmed = `${stem}${suffix}`.replace(/^-+|-+$/g, "");
  if (!stem.replace(/-+/g, "")) {
    return suffix ? `${fallback}${suffix}` : fallback;
  }
  return trimmed;
}

export function buildFilePath(
  cardId: string,
  rawName: string | undefined
): string {
  return `${FILES_DIR}/${cardId}-${sanitizeFilename(rawName)}`;
}

const nonEmpty = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

export function serializeCard(
  card: ExportableCard,
  options: {
    includeFile: boolean;
    folderNames?: ReadonlyMap<string, string>;
  } = { includeFile: false }
): SerializedCard {
  const folders: string[] = [];
  for (const id of card.folderIds ?? []) {
    const name = options.folderNames?.get(id);
    if (name !== undefined && !folders.includes(name)) {
      folders.push(name);
    }
  }
  const serialized: SerializedCard = {
    id: card.id,
    type: card.type,
    content: card.content ?? "",
    tags: Array.isArray(card.tags) ? [...card.tags] : [],
    aiTags: Array.isArray(card.aiTags) ? [...card.aiTags] : [],
    folders,
    isFavorited: card.isFavorited === true,
    isArchived: card.isArchived === true,
    isHidden: card.isHidden === true || isHiddenTagList(card.tags),
    isPinned: card.pinPosition !== undefined,
    ...(card.pinPosition === undefined
      ? {}
      : { pinPosition: card.pinPosition }),
    createdAt: toDualTimestamp(card.createdAt),
    savedAt: toDualTimestamp(card.savedAt ?? card.createdAt),
    updatedAt: toDualTimestamp(card.updatedAt),
  };

  if (typeof card.url === "string" && card.url.length > 0) {
    serialized.url = card.url;
  }
  if (typeof card.completedAt === "number") {
    serialized.completedAt = toDualTimestamp(card.completedAt);
  }
  if (typeof card.notes === "string" && card.notes.length > 0) {
    serialized.notes = card.notes;
  }
  const sourceUrl = nonEmpty(card.sourceUrl);
  if (sourceUrl !== undefined) {
    serialized.sourceUrl = sourceUrl;
    const sourceTitle = nonEmpty(card.sourceTitle);
    if (sourceTitle !== undefined) {
      serialized.sourceTitle = sourceTitle;
    }
  }
  const title = nonEmpty(card.metadataTitle);
  if (title !== undefined) {
    serialized.metadataTitle = title;
  }
  const summary = nonEmpty(card.aiSummary);
  if (summary !== undefined) {
    serialized.aiSummary = summary;
  }
  const aiLanguage = nonEmpty(card.aiLanguage);
  if (aiLanguage !== undefined) {
    serialized.aiLanguage = aiLanguage;
  }

  if (Array.isArray(card.highlights) && card.highlights.length > 0) {
    serialized.highlights = card.highlights.map((highlight) => ({
      quote: highlight.quote,
      ...(highlight.note ? { note: highlight.note } : {}),
      createdAt: toDualTimestamp(highlight.createdAt),
      anchored: highlight.anchored,
    }));
  }

  if (Array.isArray(card.colors) && card.colors.length > 0) {
    serialized.colors = card.colors.map((color) =>
      color.name ? { hex: color.hex, name: color.name } : { hex: color.hex }
    );
  }

  if (options.includeFile && card.type !== "text") {
    const fileName = sanitizeFilename(card.fileMetadata?.fileName);
    const file: SerializedCardFile = {
      path: buildFilePath(card.id, card.fileMetadata?.fileName),
      fileName,
    };
    if (card.fileMetadata?.mimeType) {
      file.mimeType = card.fileMetadata.mimeType;
    }
    if (typeof card.fileMetadata?.fileSize === "number") {
      file.fileSize = card.fileMetadata.fileSize;
    }
    if (typeof card.fileMetadata?.width === "number") {
      file.width = card.fileMetadata.width;
    }
    if (typeof card.fileMetadata?.height === "number") {
      file.height = card.fileMetadata.height;
    }
    if (typeof card.fileMetadata?.duration === "number") {
      file.duration = card.fileMetadata.duration;
    }
    serialized.file = file;
  }

  return serialized;
}

export interface ExportManifest {
  appName: string;
  counts: {
    cards: number;
    filesIncluded: number;
    filesOmitted: number;
  };
  createdAt: DualTimestamp;
  expiresAt: DualTimestamp;
  exportVersion: number;
  retentionMs: number;
  schemaVersion: number;
}

export function buildManifest(args: {
  createdAtMs: number;
  expiresAtMs: number;
  cardCount: number;
  filesIncluded: number;
  filesOmitted: number;
}): ExportManifest {
  return {
    exportVersion: EXPORT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    appName: APP_NAME,
    createdAt: toDualTimestamp(args.createdAtMs),
    expiresAt: toDualTimestamp(args.expiresAtMs),
    retentionMs: EXPORT_RETENTION_MS,
    counts: {
      cards: args.cardCount,
      filesIncluded: args.filesIncluded,
      filesOmitted: args.filesOmitted,
    },
  };
}

export function computeExpiry(completedAtMs: number): number {
  return completedAtMs + EXPORT_RETENTION_MS;
}

export function isExpired(
  expiresAtMs: number | undefined,
  nowMs: number
): boolean {
  if (expiresAtMs === undefined) {
    return false;
  }
  return nowMs >= expiresAtMs;
}
