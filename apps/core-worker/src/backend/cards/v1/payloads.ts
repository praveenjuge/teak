import { decodeRequest } from "@teak/api/issues";
import { UpdateCardRequest } from "@teak/api/schemas/cards";
import {
  explainInvalidCardSource,
  normalizeCardSource,
} from "@teak/shared/cardSource";
import { parseCardTitle } from "@teak/shared/cardTitle";
import { type CardType, isCardType } from "@teak/shared/constants";
import {
  MARKDOWN_CONTENT_MAX_BYTES,
  MARKDOWN_CONTENT_TOO_LARGE_MESSAGE,
  markdownContentByteLength,
} from "@teak/shared/markdown";
import { PUBLIC_API_CARD_TYPES } from "@teak/shared/publicApiContract";
import {
  CARD_TAG_ERROR_MESSAGES,
  MAX_TAG_NAME_LENGTH,
} from "@teak/shared/tags";
import { extractPaletteColors } from "@teak/shared/utils/colorUtils";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";

// The public API's write bodies: each check returns why an input is
// refused, or the cleaned value.

const FILE_CARD_TYPES = ["image", "video", "audio", "document"] as const;
const NOTES_MAX_BYTES = 256 * 1024;

export const explainInvalidTags = (tags: readonly string[] | undefined) =>
  tags?.some((tag) => tag.trim().length > MAX_TAG_NAME_LENGTH)
    ? CARD_TAG_ERROR_MESSAGES.TAG_TOO_LONG
    : null;

const exceedsBytes = (value: unknown, limit: number): boolean =>
  typeof value === "string" &&
  value.length * 3 > limit &&
  markdownContentByteLength(value) > limit;

/** Content keeps a text card's 512 KiB on every type; notes get 256 KiB. */
export const explainOversizedText = (fields: {
  content?: unknown;
  notes?: unknown;
}): string | null => {
  if (exceedsBytes(fields.content, MARKDOWN_CONTENT_MAX_BYTES)) {
    return MARKDOWN_CONTENT_TOO_LARGE_MESSAGE;
  }
  if (exceedsBytes(fields.notes, NOTES_MAX_BYTES)) {
    return "Notes must not exceed 256 KiB when encoded as UTF-8.";
  }
  return null;
};

export const explainCardTypeMismatch = (args: {
  cardType?: string;
  content?: string;
  notes?: string | null;
  tags?: readonly string[];
}): string | null => {
  if (!args.cardType) {
    return null;
  }
  if ((FILE_CARD_TYPES as readonly string[]).includes(args.cardType)) {
    return `\`cardType\` \`${args.cardType}\` needs an uploaded file. Upload it with POST /v1/uploads first.`;
  }
  if (args.cardType === "palette") {
    const paletteText = [args.content, args.notes, args.tags?.join(" ")]
      .filter(Boolean)
      .join("\n");
    if (extractPaletteColors(paletteText, 1).length === 0) {
      return "A `palette` card needs at least one color, such as #ff5500";
    }
  }
  return null;
};

export const parseOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseOptionalNullableString = (
  value: unknown
): string | null | undefined =>
  value === null ? null : parseOptionalString(value);

export const parseStringArray = (value: unknown): string[] | undefined => {
  if (
    !(Array.isArray(value) && value.every((entry) => typeof entry === "string"))
  ) {
    return;
  }
  const normalized = Array.from(
    new Set(value.map((entry) => entry.trim()).filter(Boolean))
  );
  return normalized.length > 0 ? normalized : [];
};

interface CreateCardFields {
  cardType?: CardType;
  content?: string;
  notes?: string | null;
  source?: string;
  tags?: string[];
}

/** What the uploader measured: a video's size, a recording's length and time. */
export interface FileFacts {
  duration?: number;
  height?: number;
  recordingTimestamp?: number;
  width?: number;
}

const FILE_FACT_KEYS = [
  "duration",
  "height",
  "recordingTimestamp",
  "width",
] as const;

const parseFileFacts = (
  value: unknown
): { error: string } | { facts: FileFacts | undefined } => {
  if (value === undefined) {
    return { facts: undefined };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "`fileFacts` must be an object" };
  }
  const facts: FileFacts = {};
  for (const [key, fact] of Object.entries(value)) {
    if (!(FILE_FACT_KEYS as readonly string[]).includes(key)) {
      return { error: `Unknown field \`fileFacts.${key}\`` };
    }
    if (!(typeof fact === "number" && Number.isFinite(fact) && fact >= 0)) {
      return { error: `\`fileFacts.${key}\` must be a number of at least 0` };
    }
    facts[key as keyof FileFacts] = fact;
  }
  return { facts };
};

export interface CreateFileCardPayload extends CreateCardFields {
  fileEtag?: string;
  fileFacts?: FileFacts;
  fileKey: string;
  fileName: string;
  fileSize?: number;
  mimeType: string;
}

export interface CreateContentCardPayload extends CreateCardFields {
  fileKey?: undefined;
  pageSnapshotKey?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  /**
   * When the link's card is in Trash: `report` saves nothing and answers
   * `inTrash`; `restore` brings that card back.
   */
  trashedDuplicate?: "report" | "restore";
  url?: string;
}

export type CreateCardPayload =
  | CreateFileCardPayload
  | CreateContentCardPayload;

type Parsed<T> = { code?: "CONTENT_TOO_LARGE"; error: string } | { payload: T };

const CREATE_KEYS = new Set([
  "cardType",
  "content",
  "fileEtag",
  "fileFacts",
  "fileKey",
  "fileName",
  "fileSize",
  "mimeType",
  "notes",
  "pageSnapshotKey",
  "source",
  "sourceTitle",
  "sourceUrl",
  "tags",
  "trashedDuplicate",
  "url",
]);

const CREATE_STRING_KEYS = [
  "cardType",
  "content",
  "fileEtag",
  "fileKey",
  "fileName",
  "mimeType",
  "pageSnapshotKey",
  "source",
  "sourceTitle",
  "sourceUrl",
  "url",
] as const;

/** `parseCreatePayload`: POST /v1/cards. */
export const parseCreatePayload = (
  payload: unknown
): Parsed<CreateCardPayload> => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { error: "Body must be a JSON object" };
  }
  const source = payload as Record<string, unknown>;
  const unknownKey = Object.keys(source).find((key) => !CREATE_KEYS.has(key));
  if (unknownKey !== undefined) {
    return { error: `Unknown field \`${unknownKey}\`` };
  }
  const wrongTypeKey = CREATE_STRING_KEYS.find(
    (key) => source[key] !== undefined && typeof source[key] !== "string"
  );
  if (wrongTypeKey !== undefined) {
    return { error: `\`${wrongTypeKey}\` must be a string` };
  }
  const { trashedDuplicate } = source;
  if (
    trashedDuplicate !== undefined &&
    trashedDuplicate !== "report" &&
    trashedDuplicate !== "restore"
  ) {
    return { error: "`trashedDuplicate` must be `report` or `restore`" };
  }

  const content =
    typeof source.content === "string" ? source.content : undefined;
  const url = parseOptionalString(source.url);
  const fileKey = parseOptionalString(source.fileKey);
  const fileEtag = parseOptionalString(source.fileEtag);
  const fileName = parseOptionalString(source.fileName);
  const mimeType = parseOptionalString(source.mimeType);
  const cardType = parseOptionalString(source.cardType);
  const notes = parseOptionalNullableString(source.notes);
  const pageSnapshotKey = parseOptionalString(source.pageSnapshotKey);
  const sourceValue = parseOptionalString(source.source);
  const cardSource = {
    sourceTitle: source.sourceTitle as string | undefined,
    sourceUrl: source.sourceUrl as string | undefined,
  };
  const tags =
    source.tags === undefined ? undefined : parseStringArray(source.tags);

  if (source.tags !== undefined && tags === undefined) {
    return { error: "`tags` must be an array of strings" };
  }
  const tagError = explainInvalidTags(tags);
  if (tagError) {
    return { error: tagError };
  }
  if (url !== undefined && !isSafeExternalUrl(url)) {
    return { error: "`url` must use the http or https scheme" };
  }
  const sourceError = explainInvalidCardSource(cardSource);
  if (sourceError) {
    return { error: sourceError };
  }
  if (cardType !== undefined && !isCardType(cardType)) {
    return {
      error: `\`cardType\` must be one of: ${PUBLIC_API_CARD_TYPES.join(", ")}`,
    };
  }
  if (
    source.fileSize !== undefined &&
    !(typeof source.fileSize === "number" && Number.isFinite(source.fileSize))
  ) {
    return { error: "`fileSize` must be a number" };
  }
  const fileSize = source.fileSize as number | undefined;

  if (
    source.notes !== undefined &&
    !(typeof source.notes === "string" || source.notes === null)
  ) {
    return { error: "`notes` must be a string or null" };
  }
  const oversized = explainOversizedText(source);
  if (oversized) {
    return { code: "CONTENT_TOO_LARGE", error: oversized };
  }

  if (fileKey) {
    if (!(fileName && mimeType)) {
      return { error: "An uploaded file needs `fileName` and `mimeType`" };
    }
    if (url) {
      return { error: "Send either `fileKey` or `url`, not both" };
    }
    if (cardSource.sourceUrl !== undefined) {
      return { error: "`sourceUrl` can't be sent with an uploaded `fileKey`" };
    }
    if (pageSnapshotKey !== undefined) {
      return {
        error: "`pageSnapshotKey` can't be sent with an uploaded `fileKey`",
      };
    }
    if (trashedDuplicate !== undefined) {
      return {
        error: "`trashedDuplicate` can't be sent with an uploaded `fileKey`",
      };
    }
    const fileFacts = parseFileFacts(source.fileFacts);
    if ("error" in fileFacts) {
      return fileFacts;
    }
    return {
      payload: {
        cardType: cardType as CardType | undefined,
        content,
        fileEtag,
        ...(fileFacts.facts ? { fileFacts: fileFacts.facts } : {}),
        fileKey,
        fileName,
        fileSize,
        mimeType,
        notes,
        source: sourceValue,
        tags,
      },
    };
  }

  if (fileName || mimeType || source.fileFacts !== undefined) {
    return {
      error:
        "`fileName`, `mimeType` and `fileFacts` need an uploaded `fileKey`",
    };
  }
  if (content === undefined && !url) {
    return { error: "Body must include `content` or `url`" };
  }
  if (cardType !== "text" && !url && !content?.trim()) {
    return { error: "`content` cannot be blank unless `cardType` is `text`" };
  }
  const typeError = explainCardTypeMismatch({ cardType, content, notes, tags });
  if (typeError) {
    return { error: typeError };
  }
  return {
    payload: {
      cardType: cardType as CardType | undefined,
      content,
      notes,
      ...(pageSnapshotKey ? { pageSnapshotKey } : {}),
      source: sourceValue,
      ...normalizeCardSource(cardSource),
      tags,
      ...(trashedDuplicate ? { trashedDuplicate } : {}),
      url,
    },
  };
};

export interface PatchCardPayload {
  addColors?: string[];
  content?: string;
  folderIds?: string[];
  isArchived?: boolean;
  metadataTitle?: string | null;
  notes?: string | null;
  removeAiTags?: string[];
  removeColors?: string[];
  tags?: string[];
  url?: string;
}

const parsePaletteColorList = (colors: readonly string[]) =>
  parseStringArray(colors) ?? [];

/**
 * `parsePatchPayload`: PATCH /v1/cards/{cardId}, decoded with the `/v1`
 * contract's `UpdateCardRequest` (which words every refusal as this route
 * always has), then cleaned: text trimmed, lists trimmed and deduplicated.
 */
export const parsePatchPayload = (
  payload: unknown
): Parsed<PatchCardPayload> => {
  const decoded = decodeRequest(UpdateCardRequest, payload);
  if ("error" in decoded) {
    return decoded;
  }
  const source = decoded.value;
  const next: PatchCardPayload = {};
  if (source.content !== undefined) {
    next.content = source.content;
  }
  if (source.url !== undefined) {
    next.url = source.url.trim();
  }
  if (source.metadataTitle !== undefined) {
    const parsed = parseCardTitle(source.metadataTitle);
    next.metadataTitle = parsed.kind === "title" ? parsed.title : null;
  }
  if (source.notes !== undefined) {
    next.notes = source.notes?.trim() || null;
  }
  const oversized = explainOversizedText(next);
  if (oversized) {
    return { code: "CONTENT_TOO_LARGE", error: oversized };
  }
  if (source.tags !== undefined) {
    next.tags = parseStringArray(source.tags) ?? [];
  }
  if (source.removeAiTags !== undefined) {
    next.removeAiTags = parseStringArray(source.removeAiTags) ?? [];
  }
  if (source.addColors !== undefined) {
    next.addColors = parsePaletteColorList(source.addColors);
  }
  if (source.removeColors !== undefined) {
    next.removeColors = parsePaletteColorList(source.removeColors);
  }
  if (source.isArchived !== undefined) {
    next.isArchived = source.isArchived;
  }
  if (source.folderIds !== undefined) {
    next.folderIds = parseStringArray(source.folderIds) ?? [];
  }
  return { payload: next };
};
