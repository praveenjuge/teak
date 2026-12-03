import {
  cardDisplayTitle,
  cardPreviewText,
} from "@teak/convex/shared/cardTitle";
import { cardTypes, TRASH_COUNT_LIMIT } from "@teak/convex/shared/constants";
import {
  clampSearchLimit,
  resolveQuickSearchCommand,
} from "@teak/convex/shared/search/constants";
import {
  compareCardsBySavedAt,
  normalizeCardListSort,
} from "@teak/convex/shared/search/sort";
import { cardUrlHost, hostForDisplay } from "@teak/convex/shared/utils/urlHost";
import { urlKey } from "@teak/convex/shared/utils/urlKey";
import { getDocumentSize, type Value } from "convex/values";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { cards } from "../../vault/schema";
import { type AppReads, appRead, convexId, ReadError } from "../appApi";
import { resolveDownloadUrl } from "../cards/fileUrls";
import {
  attachCardSummaryUrls,
  attachGridFileUrls,
  type CardDoc,
  type CardWithUrls,
  finishCardDetail,
  finishCards,
  withoutUndefined,
} from "../cards/finish";
import { keepVisible, takeCardList } from "../cards/list";
import type { ReadContext } from "../context";
import { documentFrom } from "../documents";
import { CARD_LINK_READS } from "./cardLinks";
import {
  type CreatedAtRange,
  cardListScope,
  ensureValidRange,
  loadCard,
} from "./common";
import { searchCardsByDocument } from "./documentSearch";
import {
  applyCardLevelFilters,
  findVisualMatches,
  normalizeVisualFilterArgs,
} from "./filters";
import { cardListRange, takeRange } from "./lists";
import {
  createdAtRange,
  searchCardsPaginatedArgs,
  searchCardsPaginatedHandler,
} from "./paginated";
import { type KeyedRange, pageKeyed, type RowPage } from "./paging";
import { quickCommandList } from "./planner";
import { similarAnchorSummary } from "./similar";

// Search and the card reads around it, each answering what its Convex
// function answers: `search/searchCards.ts`, `search/mobileCardSummaries.ts`,
// `search/similarSearch.ts`, `card/cardLinks.ts`, `card/topSites.ts`,
// `card/emptyTrash.ts` (trashCount), `card/findDuplicateCard.ts` and
// `card/getFileUrl.ts`.

const savedAtOfRange = (range?: CreatedAtRange) =>
  range ? { gte: range.start, lt: range.end } : undefined;

const searchCards = appRead(
  z.strictObject({
    searchQuery: z.string().optional(),
    types: z.array(z.enum(cardTypes)).optional(),
    favoritesOnly: z.boolean().optional(),
    showTrashOnly: z.boolean().optional(),
    showArchivedOnly: z.boolean().optional(),
    styleFilters: z.array(z.string()).optional(),
    hueFilters: z.array(z.string()).optional(),
    hexFilters: z.array(z.string()).optional(),
    createdAtRange: createdAtRange.optional(),
    limit: z.number().optional(),
    sort: z.enum(["newest", "oldest"]).optional(),
  }),
  async (ctx, args) => {
    const userId = ctx.teakUserId;
    if (!userId) {
      return [];
    }
    const { searchQuery, types, favoritesOnly, showTrashOnly } = args;
    const range = args.createdAtRange;
    const archived = args.showArchivedOnly ? "only" : "exclude";
    const scope = cardListScope(archived, showTrashOnly);
    const limit = clampSearchLimit(args.limit);
    const sort = normalizeCardListSort(args.sort);
    const order = sort === "oldest" ? "asc" : "desc";
    ensureValidRange(range);
    const visualFilters = normalizeVisualFilterArgs(args);
    const finish = (list: CardDoc[]) => finishCards(ctx, list);

    if (searchQuery?.trim()) {
      const command = resolveQuickSearchCommand(searchQuery);
      if (command) {
        const view = quickCommandList(command, favoritesOnly);
        const listed = takeCardList(
          ctx,
          {
            ...view.list,
            favoritesOnly: view.favoritesOnly,
            types,
            savedAt: savedAtOfRange(range),
          },
          order,
          limit
        );
        return await finish(
          applyCardLevelFilters(keepVisible(listed), {
            types,
            favoritesOnly: view.favoritesOnly,
            createdAtRange: range,
            visualFilters,
          }).slice(0, limit)
        );
      }
      const filters = {
        types,
        favoritesOnly,
        createdAtRange: range,
        visualFilters,
      };
      const found = searchCardsByDocument(ctx, {
        userId,
        searchQuery,
        isDeleted: showTrashOnly ? true : undefined,
        archived,
        isFavorited: favoritesOnly ? true : undefined,
        type: types?.length === 1 ? types[0] : undefined,
        limit: Math.max(1, limit),
        resultFilter: (card) =>
          applyCardLevelFilters([card], filters).length === 1,
      });
      return await finish(
        applyCardLevelFilters(found, filters)
          .sort((a, b) => compareCardsBySavedAt(a, b, sort))
          .slice(0, limit)
      );
    }

    if (visualFilters.hasVisualFilters) {
      return await finish(
        findVisualMatches(ctx, {
          scope,
          types,
          favoritesOnly,
          createdAtRange: range,
          visualFilters,
          limit: Math.max(limit * 3, limit + 40),
          sort,
        }).slice(0, limit)
      );
    }

    return await finish(
      keepVisible(
        takeCardList(
          ctx,
          { scope, favoritesOnly, types, savedAt: savedAtOfRange(range) },
          order,
          limit
        )
      )
    );
  }
);

const ratio = (width?: number, height?: number) =>
  width && height && width > 0 && height > 0 ? width / height : undefined;

const mediaAspectRatio = (card: CardWithUrls) => {
  if (card.type === "link") {
    const override = card.hasThumbnailOverride
      ? card.thumbnailOverride
      : undefined;
    if (override) {
      return ratio(override.width, override.height);
    }
    const preview = card.metadata?.linkPreview;
    return card.linkPreviewImageUrl
      ? ratio(preview?.imageWidth, preview?.imageHeight)
      : ratio(preview?.screenshotWidth, preview?.screenshotHeight);
  }
  return ratio(card.fileMetadata?.width, card.fileMetadata?.height);
};

const RUNNING_STAGES = new Set(["pending", "in_progress"]);

const isProcessing = (card: CardWithUrls) =>
  Object.values(card.processingStatus ?? {}).some(
    (stage) =>
      stage !== undefined &&
      typeof stage === "object" &&
      stage !== null &&
      "status" in stage &&
      RUNNING_STAGES.has(String(stage.status))
  );

/** `toMobileCardSummary`: the fields the phone apps' grids show. */
const toMobileCardSummary = (card: CardWithUrls) => {
  const previewText = cardPreviewText(card as unknown as CardDoc);
  const linkCategory = card.metadata?.linkCategory;
  return withoutUndefined({
    _creationTime: card._creationTime,
    _id: card._id,
    aspectRatio: mediaAspectRatio(card),
    colors: card.colors?.map((color) => color.hex),
    compactUrl: card.compactUrl,
    completedAt: card.completedAt,
    fileName: card.fileMetadata?.fileName,
    hasThumbnailOverride: card.hasThumbnailOverride,
    isArchived: card.isArchived || undefined,
    isFavorited: card.isFavorited || undefined,
    isProcessing: isProcessing(card) || undefined,
    linkCategory: linkCategory?.category,
    linkPrice: linkCategory?.price,
    linkPreviewImageUrl: card.linkPreviewImageUrl,
    placeholderUrl: card.placeholderUrl,
    previewText,
    screenshotUrl: card.screenshotUrl,
    thumbnailUrl: card.thumbnailUrl,
    title: cardDisplayTitle(card as unknown as CardDoc, previewText),
    type: card.type,
    url: card.url,
  });
};

const TOP_SITES_SCAN_LIMIT = 500;
const TOP_SITES_TEXT_SCAN_LIMIT = 200;
const TOP_SITES_DEFAULT_LIMIT = 8;
const TOP_SITES_MAX_LIMIT = 20;

const listTopSites = appRead(
  z.strictObject({ limit: z.number().optional() }),
  (ctx, args) => {
    if (!ctx.teakUserId) {
      return [];
    }
    const limit = Math.min(
      TOP_SITES_MAX_LIMIT,
      Math.max(1, Math.floor(args.limit ?? TOP_SITES_DEFAULT_LIMIT))
    );
    const ofType = (type: "link" | "text", count: number) =>
      takeRange(ctx, cardListRange({ types: [type] }, "desc"), count);
    const counts = new Map<string, number>();
    for (const card of keepVisible([
      ...ofType("link", TOP_SITES_SCAN_LIMIT),
      ...ofType("text", TOP_SITES_TEXT_SCAN_LIMIT),
    ])) {
      const host = cardUrlHost(card);
      if (host) {
        counts.set(host, (counts.get(host) ?? 0) + 1);
      }
    }
    return Array.from(counts, ([host, count]) => ({
      host,
      label: hostForDisplay(host),
      count,
    }))
      .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
      .slice(0, limit);
  }
);

const TRASH_COUNT_BYTES = 8 * 1024 * 1024;
const TRASH_COUNT_BATCH = 50;

const TRASHED_CARDS: KeyedRange<CardDoc> = {
  table: cards,
  where: eq(cards.isDeleted, true),
  columns: [cards.savedAt, cards.creationTime, cards.id],
  keyOf: (card) => [card.savedAt, card._creationTime, card._id],
  order: "asc",
};

/**
 * `countTrashedCards`: Convex's one page of trashed cards, oldest saved
 * first. It stops at `TRASH_COUNT_LIMIT` cards or once it has read 8 MiB of
 * them, and a page that stops says there may be more without looking.
 */
export const countTrashedCards = (ctx: Pick<ReadContext, "vault">) => {
  let count = 0;
  let bytes = 0;
  let cursor: string | null = null;
  for (;;) {
    const batch: RowPage<CardDoc> = pageKeyed(ctx, TRASHED_CARDS, {
      cursor,
      numItems: TRASH_COUNT_BATCH,
    });
    for (const card of batch.rows) {
      count += 1;
      bytes += getDocumentSize(card as unknown as Record<string, Value>);
      if (count >= TRASH_COUNT_LIMIT || bytes >= TRASH_COUNT_BYTES) {
        return { count, more: true };
      }
    }
    if (batch.isDone) {
      return { count, more: false };
    }
    cursor = batch.continueCursor;
  }
};

const trashCount = appRead(z.strictObject({}), (ctx) =>
  ctx.teakUserId ? countTrashedCards(ctx) : { count: 0, more: false }
);

const findDuplicateCard = appRead(
  z.strictObject({ url: z.string() }),
  async (ctx, args) => {
    const userId = ctx.teakUserId;
    const key = urlKey(args.url);
    if (!(userId && key)) {
      return null;
    }
    const duplicate = documentFrom<CardDoc>(
      cards,
      ctx.vault
        .select()
        .from(cards)
        .where(
          and(
            eq(cards.userId, userId),
            eq(cards.urlKey, key),
            isNull(cards.isDeleted)
          )
        )
        .orderBy(desc(cards.creationTime), desc(cards.id))
        .limit(1)
        .values()
    );
    return duplicate ? await finishCardDetail(ctx, duplicate) : null;
  }
);

const UNAUTHENTICATED_ERROR = {
  code: "UNAUTHENTICATED",
  message: "User must be authenticated",
};

const getFileDownloadUrl = appRead(
  z.strictObject({ cardId: convexId() }),
  async (ctx: ReadContext, args) => {
    if (!ctx.teakUserId) {
      throw new ReadError(UNAUTHENTICATED_ERROR);
    }
    const card = loadCard(ctx, args.cardId);
    if (!card || card.userId !== ctx.teakUserId) {
      // A plain error on Convex, which the app API answers as a 500.
      throw new Error("Card not found");
    }
    const fileName = card.fileMetadata?.fileName;
    if (!(card.fileKey && fileName)) {
      return null;
    }
    return await resolveDownloadUrl(ctx.env, card.fileKey, fileName);
  }
);

export const SEARCH_READS: AppReads = {
  ...CARD_LINK_READS,
  "cards:searchCards": searchCards,
  "cards:searchCardsPaginated": appRead(searchCardsPaginatedArgs, (ctx, args) =>
    searchCardsPaginatedHandler(ctx, args, attachGridFileUrls)
  ),
  "cards:searchMobileCardSummariesPaginated": appRead(
    searchCardsPaginatedArgs,
    async (ctx, args) => {
      const result = await searchCardsPaginatedHandler(
        ctx,
        args,
        attachCardSummaryUrls
      );
      return { ...result, page: result.page.map(toMobileCardSummary) };
    }
  ),
  "cards:similarAnchorSummary": similarAnchorSummary,
  "cards:listTopSites": listTopSites,
  "cards:trashCount": trashCount,
  "cards:findDuplicateCard": findDuplicateCard,
  "cards:getFileDownloadUrl": getFileDownloadUrl,
};
