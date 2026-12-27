import { documentSize, type Value } from "@teak/api/appApi/wireValue";
import { cardDisplayTitle, cardPreviewText } from "@teak/shared/cardTitle";
import { cardTypes, TRASH_COUNT_LIMIT } from "@teak/shared/constants";
import {
  clampSearchLimit,
  resolveQuickSearchCommand,
} from "@teak/shared/search/constants";
import {
  compareCardsBySavedAt,
  normalizeCardListSort,
} from "@teak/shared/search/sort";
import { cardUrlHost, hostForDisplay } from "@teak/shared/utils/urlHost";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Effect, Schema } from "effect";
import { downloadUrl } from "../cards/fileUrls";
import {
  attachCardSummaryUrls,
  attachGridFileUrls,
  type CardDoc,
  type CardWithUrls,
  finishedCardDetail,
  finishedCards,
  mediaAspectRatio,
  withoutUndefined,
} from "../cards/finish";
import { keepVisible, takeCardList } from "../cards/list";
import { type AppReads, appRead, DocumentId, ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { cards } from "../vault/schema";
import { eq } from "../vault/sqlExpr";
import { vaultDocument } from "../vault/vaultSql";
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
  searchPaginated,
} from "./paginated";
import { type KeyedRange, pageKeyed, type RowPage } from "./paging";
import { quickCommandList } from "./planner";
import { similarAnchorSummary } from "./similar";

const savedAtOfRange = (range?: CreatedAtRange) =>
  range ? { gte: range.start, lt: range.end } : undefined;

const searchCards = appRead(
  Schema.Struct({
    searchQuery: Schema.optional(Schema.String),
    types: Schema.mutable(Schema.Array(Schema.Literals(cardTypes))).pipe(
      Schema.optional
    ),
    favoritesOnly: Schema.optional(Schema.Boolean),
    showTrashOnly: Schema.optional(Schema.Boolean),
    showArchivedOnly: Schema.optional(Schema.Boolean),
    styleFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(
      Schema.optional
    ),
    hueFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(
      Schema.optional
    ),
    hexFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(
      Schema.optional
    ),
    createdAtRange: createdAtRange.pipe(Schema.optional),
    limit: Schema.optional(Schema.Finite),
    sort: Schema.Literals(["newest", "oldest"]).pipe(Schema.optional),
  }),
  Effect.fnUntraced(function* (ctx, args) {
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
    yield* ensureValidRange(range);
    const visualFilters = yield* normalizeVisualFilterArgs(args);
    const finish = (list: CardDoc[]) => finishedCards(ctx, list);

    if (searchQuery?.trim()) {
      const command = resolveQuickSearchCommand(searchQuery);
      if (command) {
        const view = quickCommandList(command, favoritesOnly);
        const listed = yield* takeCardList(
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
        return yield* finish(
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
      const found = yield* searchCardsByDocument(ctx, {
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
      return yield* finish(
        applyCardLevelFilters(found, filters)
          .sort((a, b) => compareCardsBySavedAt(a, b, sort))
          .slice(0, limit)
      );
    }

    if (visualFilters.hasVisualFilters) {
      return yield* finish(
        (yield* findVisualMatches(ctx, {
          scope,
          types,
          favoritesOnly,
          createdAtRange: range,
          visualFilters,
          limit: Math.max(limit * 3, limit + 40),
          sort,
        })).slice(0, limit)
      );
    }

    return yield* finish(
      keepVisible(
        yield* takeCardList(
          ctx,
          { scope, favoritesOnly, types, savedAt: savedAtOfRange(range) },
          order,
          limit
        )
      )
    );
  })
);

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
  Schema.Struct({ limit: Schema.optional(Schema.Finite) }),
  Effect.fnUntraced(function* (ctx, args) {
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
      ...(yield* ofType("link", TOP_SITES_SCAN_LIMIT)),
      ...(yield* ofType("text", TOP_SITES_TEXT_SCAN_LIMIT)),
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
  })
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
 * `countTrashedCards`: one page of trashed cards, oldest saved
 * first. It stops at `TRASH_COUNT_LIMIT` cards or once it has read 8 MiB of
 * them, and a page that stops says there may be more without looking.
 */
export const countTrashedCards = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">
) {
  let count = 0;
  let bytes = 0;
  let cursor: string | null = null;
  while (true) {
    const batch: RowPage<CardDoc> = yield* pageKeyed(ctx, TRASHED_CARDS, {
      cursor,
      numItems: TRASH_COUNT_BATCH,
    });
    for (const card of batch.rows) {
      count += 1;
      bytes += documentSize(card as unknown as Record<string, Value>);
      if (count >= TRASH_COUNT_LIMIT || bytes >= TRASH_COUNT_BYTES) {
        return { count, more: true };
      }
    }
    if (batch.isDone) {
      return { count, more: false };
    }
    cursor = batch.continueCursor;
  }
});

const trashCount = appRead(
  Schema.Struct({}),
  Effect.fnUntraced(function* (ctx) {
    return ctx.teakUserId
      ? yield* countTrashedCards(ctx)
      : { count: 0, more: false };
  })
);

const findDuplicateCard = appRead(
  Schema.Struct({ url: Schema.String }),
  Effect.fnUntraced(function* (ctx, args) {
    const userId = ctx.teakUserId;
    const key = urlKey(args.url);
    if (!(userId && key)) {
      return null;
    }
    const duplicate = yield* vaultDocument<CardDoc>(
      ctx.vault,
      cards,
      ctx.vault
        .sql`WHERE url_key = ${key} AND is_deleted IS NULL ORDER BY creation_time DESC, id DESC LIMIT 1`
    );
    return duplicate ? finishedCardDetail(ctx, duplicate) : null;
  })
);

const UNAUTHENTICATED_ERROR = {
  code: "UNAUTHENTICATED",
  message: "User must be authenticated",
};

const getFileDownloadUrl = appRead(
  Schema.Struct({ cardId: DocumentId }),
  Effect.fn("search.getFileDownloadUrl")(function* (ctx: ReadContext, args) {
    if (!ctx.teakUserId) {
      return yield* Effect.fail(new ReadError(UNAUTHENTICATED_ERROR));
    }
    const card = yield* loadCard(ctx, args.cardId);
    if (!card) {
      // A plain error, which the app API answers as a 500.
      return yield* Effect.fail(new Error("Card not found"));
    }
    const fileName = card.fileMetadata?.fileName;
    if (!(card.fileKey && fileName)) {
      return null;
    }
    return yield* downloadUrl(ctx.env, card.fileKey, fileName);
  })
);

export const SEARCH_READS: AppReads = {
  ...CARD_LINK_READS,
  "cards:searchCards": searchCards,
  "cards:searchCardsPaginated": appRead(searchCardsPaginatedArgs, (ctx, args) =>
    Effect.map(
      searchPaginated(ctx, args, attachGridFileUrls),
      ({ wordsMatched: _, ...result }) => result
    )
  ),
  "cards:searchMobileCardSummariesPaginated": appRead(
    searchCardsPaginatedArgs,
    (ctx, args) =>
      Effect.map(
        searchPaginated(ctx, args, attachCardSummaryUrls),
        ({ wordsMatched: _, ...result }) => ({
          ...result,
          page: result.page.map(toMobileCardSummary),
        })
      )
  ),
  "cards:similarAnchorSummary": similarAnchorSummary,
  "cards:listTopSites": listTopSites,
  "cards:trashCount": trashCount,
  "cards:findDuplicateCard": findDuplicateCard,
  "cards:getFileDownloadUrl": getFileDownloadUrl,
};
