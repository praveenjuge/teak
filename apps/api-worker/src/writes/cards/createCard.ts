import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardCreationSource } from "@teak/convex/shared/analytics";
import { normalizeCardSource } from "@teak/convex/shared/cardSource";
import { truncateCardTitle } from "@teak/convex/shared/cardTitle";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  type CardType,
} from "@teak/convex/shared/constants";
import { pageArchiveSkipReason } from "@teak/convex/shared/pageArchive";
import {
  buildInitialProcessingStatus,
  mergeProcessingStages,
  stageCompleted,
  stagePending,
} from "@teak/convex/shared/processingStatus";
import { normalizeQuoteContent } from "@teak/convex/shared/quoteFormatting";
import { isBareLinkContent } from "@teak/convex/shared/utils/bareLink";
import {
  buildColorFacets,
  extractPaletteColors,
  MAX_PALETTE_COLORS,
} from "@teak/convex/shared/utils/colorUtils";
import { extractUrlFromContent } from "@teak/convex/shared/utils/linkDetection";
import { assertSafeExternalUrl } from "@teak/convex/shared/utils/safeUrl";
import { urlKey } from "@teak/convex/shared/utils/urlKey";
import { filesCardKeyPrefix, parseFilesKeyPrefix } from "@teak/files-protocol";
import { and, desc, eq, isNull } from "drizzle-orm";
import { cards } from "../../vault/schema";
import { convexError, refuse, type WriteContext } from "../context";
import {
  isCardRunInFlight,
  queueBackendEvent,
  queueCardOutcome,
  queueCardProcessing,
  queueObjectDeletion,
} from "../outbox";
import { spendLimit } from "../rateLimits";
import { type CardPatch, insertCard, patchCard } from "./cardWrites";
import { autoTagsForJoinedFolders } from "./folderMembership";
import {
  normalizeCardTags,
  updateCardField,
  validateTextCardContent,
} from "./updateCard";
import { ensureCardUsageShards } from "./usage";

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
  /** The caller's own pending page snapshot, already checked. */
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
  /** `inTrash`: nothing was saved, since the link's card is in Trash. */
  outcome: "created" | "inTrash" | "resaved";
  wasArchived?: boolean;
  wasTrashed?: boolean;
}

export type TrashedDuplicate = "report" | "restore" | undefined;

/** What an import keeps from its source (`ImportedVisibleFields`). */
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

const takeClientFileMetadata = (metadata: Record<string, unknown>) => {
  const taken: Record<string, string | number> = {};
  for (const [field, expected] of Object.entries(CLIENT_FILE_METADATA_FIELDS)) {
    const value = metadata[field];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== expected) {
      throw refuse("INVALID_INPUT", `metadata.${field} must be a ${expected}`);
    }
    taken[field] = value as string | number;
    delete metadata[field];
  }
  return Object.keys(taken).length > 0 ? taken : undefined;
};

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

/** `buildR2UserPrefix`: where the caller's stored objects live. */
export const userKeyPrefix = (ctx: WriteContext) =>
  filesCardKeyPrefix(
    parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX),
    ctx.teakUserId
  );

const assertClientKeysInUserNamespace = (
  ctx: WriteContext,
  keys: Record<string, string | undefined>
) => {
  const userPrefix = `${userKeyPrefix(ctx)}/`;
  for (const [label, key] of Object.entries(keys)) {
    if (key !== undefined && !key.startsWith(userPrefix)) {
      throw refuse(
        "INVALID_STORAGE_KEY",
        `${label} does not belong to the current user`
      );
    }
  }
};

/** `authorizeCardSave`: spends a card creation token and reads the plan. */
export const authorizeCardSave = (ctx: WriteContext) => {
  const limited = spendLimit(ctx, "cardCreation", { key: ctx.teakUserId });
  if (!limited.ok) {
    throw convexError({
      code: CARD_ERROR_CODES.RATE_LIMITED,
      message: CARD_ERROR_MESSAGES.RATE_LIMITED,
      retryAt: ctx.now + limited.retryAfter,
    });
  }
  if (ctx.account.deleting) {
    throw refuse(
      "ACCOUNT_DELETION_IN_PROGRESS",
      "Account deletion is already in progress"
    );
  }
  return { hasPremium: ctx.account.hasPremium };
};

/** `findLiveCardByUrl` / `findTrashedCardByUrl`: the newest card of a link. */
export const findCardByUrl = (
  ctx: WriteContext,
  url: string,
  trashed: boolean
): CardDoc | null => {
  const key = urlKey(url);
  if (!key) {
    return null;
  }
  return (
    ctx.docs.decode<CardDoc>(
      cards,
      ctx.docs
        .select(cards)
        .where(
          and(
            eq(cards.urlKey, key),
            trashed ? eq(cards.isDeleted, true) : isNull(cards.isDeleted)
          )
        )
        .orderBy(desc(cards.creationTime))
        .limit(1)
        .values()
    )[0] ?? null
  );
};

/**
 * `resaveCard`: moves a saved card to the top of "Newest first" and back
 * from Archive. A page the extension sent replaces the saved copy (unless
 * highlights froze it): at once, unless a run is in flight, which picks the
 * page up when it ends.
 */
const resaveCard = (
  ctx: WriteContext,
  card: CardDoc,
  {
    pageSnapshotKey,
    source,
  }: { pageSnapshotKey?: string; source: CardCreationSource }
): CreateCardOutcome => {
  const wasArchived = card.isArchived === true;
  const frozen =
    pageSnapshotKey !== undefined && pageArchiveSkipReason(card) === "frozen";
  if (frozen) {
    queueObjectDeletion(ctx, pageSnapshotKey);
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
    queueObjectDeletion(ctx, card.pendingPageSnapshotKey);
  }
  const archiveNow =
    snapshot !== null &&
    pageArchiveSkipReason({ ...card, ...snapshot }) === null &&
    !isCardRunInFlight(ctx, card);
  patchCard(ctx, card._id, {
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
    queueCardProcessing(ctx, card._id, { archiveOnly: true });
  }
  queueBackendEvent(ctx, "card_resaved", card.userId, {
    source,
    was_archived: wasArchived,
  });
  return {
    cardId: card._id,
    outcome: "resaved",
    ...(wasArchived ? { wasArchived: true } : {}),
  };
};

/** `createCardForUserHandler`. */
export const createCardForUser = (
  ctx: WriteContext,
  args: CreateCardArgs,
  options: {
    importedVisibleFields?: ImportedVisibleFields;
    /** Runs once the card is counted, so a refused card makes no folders. */
    resolveFolderIds?: () => string[];
    skipResave?: boolean;
    source?: CardCreationSource;
    trashedDuplicate?: TrashedDuplicate;
  } = {}
): CreateCardOutcome => {
  const source = options.source ?? "unknown";
  const tags = args.tags && normalizeCardTags(args.tags);
  const { hasPremium } = authorizeCardSave(ctx);

  assertClientKeysInUserNamespace(ctx, {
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

  const fileMetadata = takeClientFileMetadata(processedMetadata);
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
  if (cardType === "quote" && quoteNormalization.removedQuotes) {
    finalContent = quoteNormalization.text;
  }
  if (cardType === "text") {
    finalContent = validateTextCardContent(finalContent);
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
    const existing = findCardByUrl(ctx, finalUrl, false);
    if (existing) {
      return resaveCard(ctx, existing, { pageSnapshotKey, source });
    }
    const trashed = options.trashedDuplicate
      ? findCardByUrl(ctx, finalUrl, true)
      : null;
    if (trashed && options.trashedDuplicate === "report") {
      if (pageSnapshotKey) {
        queueObjectDeletion(ctx, pageSnapshotKey);
      }
      return { cardId: trashed._id, outcome: "inTrash" };
    }
    if (trashed) {
      updateCardField(ctx, { cardId: trashed._id, field: "restore" });
      const restored = ctx.docs.get<CardDoc>(cards, trashed._id);
      if (restored) {
        return {
          ...resaveCard(ctx, restored, { pageSnapshotKey, source }),
          wasTrashed: true,
        };
      }
    }
  }

  ensureCardUsageShards(ctx, hasPremium);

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
  const cardId = insertCard(
    ctx,
    {
      userId: ctx.teakUserId,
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
        ? (inserted) => {
            const folderIds = resolveFolderIds();
            if (!folderIds.length) {
              return;
            }
            const { tags: folderTags } = autoTagsForJoinedFolders(
              ctx,
              inserted,
              folderIds,
              []
            );
            return {
              folderIds: folderIds as CardDoc["folderIds"],
              ...(folderTags ? { tags: folderTags } : {}),
            };
          }
        : undefined,
    }
  );
  queueCardProcessing(ctx, cardId);
  queueCardOutcome(ctx, {
    cardId,
    cardType,
    outcome: "success",
    source,
    userId: ctx.teakUserId,
  });
  return { cardId, outcome: "created" };
};
