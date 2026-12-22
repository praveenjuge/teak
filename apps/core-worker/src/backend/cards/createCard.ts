import type { Doc } from "@teak/api/appApi/model";
import type { CardCreationSource } from "@teak/shared/analytics";
import { normalizeCardSource } from "@teak/shared/cardSource";
import { truncateCardTitle } from "@teak/shared/cardTitle";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  type CardType,
} from "@teak/shared/constants";
import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { pageArchiveSkipReason } from "@teak/shared/pageArchive";
import {
  buildInitialProcessingStatus,
  mergeProcessingStages,
  stageCompleted,
  stagePending,
} from "@teak/shared/processingStatus";
import { normalizeQuoteContent } from "@teak/shared/quoteFormatting";
import { isBareLinkContent } from "@teak/shared/utils/bareLink";
import {
  buildColorFacets,
  extractPaletteColors,
  MAX_PALETTE_COLORS,
} from "@teak/shared/utils/colorUtils";
import { extractUrlFromContent } from "@teak/shared/utils/linkDetection";
import { assertSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Effect } from "effect";
import type { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import { appError, refuse, type WriteContext } from "../writes/context";
import {
  isCardRunInFlight,
  queueBackendEvent,
  queueCardOutcome,
  queueCardProcessing,
  queueObjectDeletion,
} from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";
import { type CardPatch, insertCard, patchCard } from "./cardWrites";
import { autoTagsForJoinedFolders } from "./folderMembership";
import {
  normalizeCardTags,
  updateCardField,
  validateTextCardContent,
} from "./updateCard";
import { assertCardCapacity } from "./usage";

// `card/createCard.ts`: saving a card. A bare link that's already saved moves
// that card to the top instead of making a second one; one only in Trash is
// made again, reported, or restored, as the caller asks.

type CardDoc = Doc<"cards">;

export interface CreateCardArgs {
  colors?: CardDoc["colors"];
  content: string;
  fileKey?: string;
  metadata?: unknown;
  notes?: string;
  pageSnapshotKey?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  tags?: string[];
  thumbnailKey?: string;
  type?: CardType;
  url?: string;
}

export interface CreateCardOutcome {
  cardId: string;
  outcome: "created" | "inTrash" | "resaved";
  wasArchived?: boolean;
  wasTrashed?: boolean;
}

export type TrashedDuplicate = "report" | "restore" | undefined;

export interface ImportedVisibleFields {
  completedAt?: number;
  createdAt?: number;
  isArchived?: boolean;
  isFavorited?: boolean;
  metadataTitle?: string;
  /** When the card was last saved; never before `createdAt`. */
  savedAt?: number;
}

const PIPELINE_OWNED_METADATA_FIELDS = ["linkCategory", "linkPreview"] as const;

const CLIENT_FILE_METADATA_FIELDS = {
  fileName: "string",
  fileSize: "number",
  mimeType: "string",
  duration: "number",
  width: "number",
  height: "number",
  recordingTimestamp: "number",
} as const;

const takeClientFileMetadata = Effect.fnUntraced(function* (
  metadata: Record<string, unknown>
) {
  const taken: Record<string, string | number> = {};
  for (const [field, expected] of Object.entries(CLIENT_FILE_METADATA_FIELDS)) {
    const value = metadata[field];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== expected) {
      return yield* Effect.fail(
        refuse("INVALID_INPUT", `metadata.${field} must be a ${expected}`)
      );
    }
    taken[field] = value as string | number;
    delete metadata[field];
  }
  return Object.keys(taken).length > 0 ? taken : undefined;
});

export const resolveCreatedCardType = ({
  providedType,
  hasUrl,
  isQuoted,
}: {
  providedType: CardType | undefined;
  hasUrl: boolean;
  isQuoted: boolean;
}): CardType => {
  if (providedType) {
    return providedType;
  }
  if (isQuoted) {
    return "quote";
  }
  return hasUrl ? "link" : "text";
};

export const userKeyPrefix = (ctx: WriteContext) =>
  filesCardKeyPrefix(
    parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    ctx.teakUserId
  );

const assertClientKeysInUserNamespace = Effect.fnUntraced(function* (
  ctx: WriteContext,
  keys: Record<string, string | undefined>
) {
  const userPrefix = `${userKeyPrefix(ctx)}/`;
  for (const [label, key] of Object.entries(keys)) {
    if (key !== undefined && !key.startsWith(userPrefix)) {
      return yield* Effect.fail(
        refuse(
          "INVALID_STORAGE_KEY",
          `${label} does not belong to the current user`
        )
      );
    }
  }
});

export const authorizeCardSave = Effect.fnUntraced(function* (
  ctx: WriteContext
) {
  const limited = yield* spendLimit(ctx, "cardCreation", {
    key: ctx.teakUserId,
  });
  if (!limited.ok) {
    return yield* Effect.fail(
      appError({
        code: CARD_ERROR_CODES.RATE_LIMITED,
        message: CARD_ERROR_MESSAGES.RATE_LIMITED,
        retryAt: ctx.now + limited.retryAfter,
      })
    );
  }
  if (ctx.account.deleting) {
    return yield* Effect.fail(
      refuse(
        "ACCOUNT_DELETION_IN_PROGRESS",
        "Account deletion is already in progress"
      )
    );
  }
  return { hasPremium: ctx.account.hasPremium };
});

export const findCardByUrl = Effect.fnUntraced(function* (
  ctx: WriteContext,
  url: string,
  trashed: boolean
): Effect.fn.Return<CardDoc | null> {
  const key = urlKey(url);
  if (!key) {
    return null;
  }
  return (
    (yield* ctx.docs.all<CardDoc>(
      cards,
      ctx.docs
        .sql`WHERE url_key = ${key} AND ${trashed ? ctx.docs.sql`is_deleted = 1` : ctx.docs.sql`is_deleted IS NULL`} ORDER BY creation_time DESC LIMIT 1`
    ))[0] ?? null
  );
});

const resaveCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  {
    pageSnapshotKey,
    source,
  }: { pageSnapshotKey?: string; source: CardCreationSource }
): Effect.fn.Return<CreateCardOutcome> {
  const wasArchived = card.isArchived === true;
  const frozen =
    pageSnapshotKey !== undefined && pageArchiveSkipReason(card) === "frozen";
  if (frozen) {
    yield* queueObjectDeletion(ctx, pageSnapshotKey);
  }
  const snapshot =
    pageSnapshotKey && !frozen
      ? {
          pendingPageSnapshotKey: pageSnapshotKey,
          pendingPageSnapshotAt: ctx.now,
        }
      : null;
  if (
    snapshot &&
    card.pendingPageSnapshotKey &&
    card.pendingPageSnapshotKey !== pageSnapshotKey
  ) {
    yield* queueObjectDeletion(ctx, card.pendingPageSnapshotKey);
  }
  const archiveNow =
    snapshot !== null &&
    pageArchiveSkipReason({ ...card, ...snapshot }) === null &&
    !(yield* isCardRunInFlight(ctx, card));
  yield* patchCard(ctx, card._id, {
    savedAt: ctx.now,
    updatedAt: ctx.now,
    ...(wasArchived ? { isArchived: undefined, archivedAt: undefined } : {}),
    ...(snapshot ?? {}),
    ...(archiveNow
      ? {
          processingStatus: mergeProcessingStages(card.processingStatus, {
            archive: stagePending(),
            article: stagePending(),
          }),
        }
      : {}),
  } as CardPatch);
  if (archiveNow) {
    yield* queueCardProcessing(ctx, card._id, { archiveOnly: true });
  }
  yield* queueBackendEvent(ctx, "card_resaved", ctx.teakUserId, {
    source,
    was_archived: wasArchived,
  });
  return {
    cardId: card._id,
    outcome: "resaved",
    ...(wasArchived ? { wasArchived: true } : {}),
  };
});

export const createCardForUser = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: CreateCardArgs,
  options: {
    importedVisibleFields?: ImportedVisibleFields;
    resolveFolderIds?: () => Effect.Effect<string[], ReadError>;
    skipResave?: boolean;
    source?: CardCreationSource;
    trashedDuplicate?: TrashedDuplicate;
  } = {}
): Effect.fn.Return<CreateCardOutcome, ReadError> {
  const source = options.source ?? "unknown";
  const tags =
    args.tags &&
    (yield* normalizeCardTags(args.tags, [], {
      asWritten: source === "import",
    }));
  const { hasPremium } = yield* authorizeCardSave(ctx);

  yield* assertClientKeysInUserNamespace(ctx, {
    fileKey: args.fileKey,
    thumbnailKey: args.thumbnailKey,
  });

  const providedType = args.type;
  const explicitText = providedType === "text";
  let finalContent = args.content;
  let finalUrl = assertSafeExternalUrl(args.url);
  const processedMetadata = {
    ...((args.metadata as Record<string, unknown> | undefined) || {}),
  };
  const classificationStatus = providedType
    ? stageCompleted(ctx.now, 1)
    : stagePending();

  const fileMetadata = yield* takeClientFileMetadata(processedMetadata);
  for (const field of PIPELINE_OWNED_METADATA_FIELDS) {
    delete processedMetadata[field];
  }

  if (!(explicitText || finalUrl) && args.content.trim()) {
    const urlExtraction = extractUrlFromContent(args.content);
    if (urlExtraction.url) {
      finalUrl = urlExtraction.url;
      finalContent = urlExtraction.cleanedContent;
    }
  }

  const quoteNormalization = normalizeQuoteContent(finalContent);
  const cardType = resolveCreatedCardType({
    providedType,
    hasUrl: Boolean(finalUrl),
    isQuoted: quoteNormalization.removedQuotes,
  });
  if (cardType === "quote") {
    finalContent = quoteNormalization.text;
  }
  if (cardType === "text") {
    finalContent = yield* validateTextCardContent(finalContent);
  }

  const pageSnapshotKey =
    cardType === "link" ? args.pageSnapshotKey : undefined;

  if (
    !options.skipResave &&
    cardType === "link" &&
    finalUrl &&
    !(args.fileKey || args.thumbnailKey) &&
    isBareLinkContent(args.content, finalUrl)
  ) {
    const existing = yield* findCardByUrl(ctx, finalUrl, false);
    if (existing) {
      return yield* resaveCard(ctx, existing, { pageSnapshotKey, source });
    }
    const trashed = options.trashedDuplicate
      ? yield* findCardByUrl(ctx, finalUrl, true)
      : null;
    if (trashed && options.trashedDuplicate === "report") {
      if (pageSnapshotKey) {
        yield* queueObjectDeletion(ctx, pageSnapshotKey);
      }
      return { cardId: trashed._id, outcome: "inTrash" };
    }
    if (trashed) {
      yield* updateCardField(ctx, { cardId: trashed._id, field: "restore" });
      const restored = yield* ctx.docs.get<CardDoc>(cards, trashed._id);
      if (restored) {
        return {
          ...(yield* resaveCard(ctx, restored, { pageSnapshotKey, source })),
          wasTrashed: true,
        };
      }
    }
  }

  yield* assertCardCapacity(ctx, hasPremium);

  let resolvedColors = args.colors;
  if (!resolvedColors && cardType === "palette") {
    const paletteText = [
      finalContent,
      args.notes ?? "",
      tags ? tags.join(" ") : "",
    ]
      .filter(Boolean)
      .join("\n");
    const parsedColors = extractPaletteColors(paletteText, MAX_PALETTE_COLORS);
    resolvedColors = parsedColors.length > 0 ? parsedColors : undefined;
  }
  const { colorHexes, colorHues } = buildColorFacets(resolvedColors);

  const imported = options.importedVisibleFields;
  const importedTitle = truncateCardTitle(imported?.metadataTitle ?? "");
  const { resolveFolderIds } = options;
  const cardId = yield* insertCard(
    ctx,
    {
      content: finalContent,
      type: cardType,
      url: finalUrl,
      ...normalizeCardSource({
        sourceTitle: args.sourceTitle,
        sourceUrl: args.sourceUrl,
      }),
      fileKey: args.fileKey,
      thumbnailKey: args.thumbnailKey,
      tags,
      notes: args.notes,
      metadata:
        Object.keys(processedMetadata).length > 0
          ? (processedMetadata as CardDoc["metadata"])
          : undefined,
      fileMetadata,
      colors: resolvedColors,
      colorHexes,
      colorHues,
      processingStatus: buildInitialProcessingStatus({
        now: ctx.now,
        cardType,
        classificationStatus,
      }),
      ...(pageSnapshotKey
        ? {
            pendingPageSnapshotKey: pageSnapshotKey,
            pendingPageSnapshotAt: ctx.now,
          }
        : {}),
      createdAt: imported?.createdAt ?? ctx.now,
      ...(imported?.savedAt === undefined
        ? {}
        : {
            savedAt: Math.max(imported.savedAt, imported.createdAt ?? ctx.now),
          }),
      updatedAt: ctx.now,
      isFavorited: imported?.isFavorited,
      ...(cardType === "link" &&
        imported?.completedAt !== undefined && {
          completedAt: imported.completedAt,
        }),
      ...(imported?.isArchived
        ? { isArchived: true as const, archivedAt: ctx.now }
        : {}),
      ...(importedTitle
        ? { metadataTitle: importedTitle, metadataTitleEdited: true }
        : {}),
      ...(cardType === "link" && { metadataStatus: "pending" as const }),
    } as Parameters<typeof insertCard>[1],
    {
      hasPremium,
      finish: resolveFolderIds
        ? Effect.fnUntraced(function* (inserted) {
            const folderIds = yield* resolveFolderIds();
            if (!folderIds.length) {
              return;
            }
            const { tags: folderTags } = yield* autoTagsForJoinedFolders(
              ctx,
              inserted,
              folderIds,
              []
            );
            return {
              folderIds: folderIds as CardDoc["folderIds"],
              ...(folderTags ? { tags: folderTags } : {}),
            };
          })
        : undefined,
    }
  );
  yield* queueCardProcessing(ctx, cardId);
  yield* queueCardOutcome(ctx, {
    cardId,
    cardType,
    outcome: "success",
    source,
    userId: ctx.teakUserId,
  });
  return { cardId, outcome: "created" };
});
