import { CARD_LIST_INCLUDES, type CardListInclude } from "@teak/api/contract";
import type { LibrarySearch } from "@teak/api/schemas/cardHelpers";
import { cardTileText } from "@teak/shared/cardTileText";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { Clock, Effect, Option } from "effect";
import { contractQuery, decodeInput } from "../../reads/v1/appBacked";
import type { V1Reads } from "../../reads/v1/envelope";
import { v1Json } from "../../reads/v1/envelope";
import {
  type SearchCardsPaginatedArgs,
  searchCardsPaginatedArgs,
  searchPaginated,
  unsigned,
} from "../../search/paginated";
import { suggestSpelling } from "../../search/spelling";
import { signatureExpiry } from "../fileUrls";
import { attachGridFileUrls, type CardDoc } from "../finish";
import { serializeListCard } from "./cardSerialize";
import { matchHighlights } from "./highlightMatches";

type LibrarySearchInput = typeof LibrarySearch.Type;

const ALL_INCLUDES = new Set<CardListInclude>(CARD_LIST_INCLUDES);
const GRID_EXCERPT_LENGTH = 1200;

const gridPreviewOf = (card: ReturnType<typeof serializeListCard>) => {
  const {
    aiTranscript: _transcript,
    article: _article,
    detailUrl: _detailUrl,
    filePreview: _filePreview,
    linkFacts: _linkFacts,
    notes: _notes,
    ...listed
  } = card;
  // The web app draws word tiles from this plain text, so its first load
  // needs no Markdown parser (`WEB_ONLY_ITEM_FIELDS` in @teak/api/webOnly).
  const tileText = cardTileText(listed);
  const tile = tileText ? { ...listed, tileText } : listed;
  if (!tile.content || tile.content.length <= GRID_EXCERPT_LENGTH) {
    return tile;
  }
  const finalUnit = tile.content.charCodeAt(GRID_EXCERPT_LENGTH - 1);
  const endsInSurrogate = finalUnit >= 0xd8_00 && finalUnit <= 0xdb_ff;
  return {
    ...tile,
    content: tile.content.slice(
      0,
      GRID_EXCERPT_LENGTH - Number(endsInSurrogate)
    ),
    contentIsExcerpt: true,
  };
};

export const libraryAppArgs = (
  search: LibrarySearchInput
): Omit<SearchCardsPaginatedArgs, "paginationOpts"> => ({
  ...(search.q === undefined ? {} : { searchQuery: search.q }),
  ...(search.type ? { types: [...search.type] } : {}),
  ...(search.favorited ? { favoritesOnly: true } : {}),
  ...(search.trashed ? { showTrashOnly: true } : {}),
  ...(search.archived === "only" ? { showArchivedOnly: true } : {}),
  ...(search.style ? { styleFilters: [...search.style] } : {}),
  ...(search.hue ? { hueFilters: [...search.hue] } : {}),
  ...(search.hex ? { hexFilters: [...search.hex] } : {}),
  ...(search.savedFrom !== undefined || search.savedTo !== undefined
    ? {
        createdAtRange: {
          start: search.savedFrom ?? 0,
          end: search.savedTo ?? Number.MAX_SAFE_INTEGER,
        },
      }
    : {}),
  ...(search.sort ? { sort: search.sort } : {}),
  ...(search.shuffleSeed === undefined
    ? {}
    : { shuffleSeed: search.shuffleSeed }),
  ...(search.folder ? { folderId: search.folder } : {}),
  ...(search.folderQuery === undefined
    ? {}
    : { folderQuery: search.folderQuery }),
  ...(search.tag === undefined ? {} : { tag: search.tag }),
  ...(search.mode ? { mode: search.mode } : {}),
  ...(search.excludePinned ? { excludePinned: true } : {}),
});

export const CARD_LIBRARY_V1_READS: V1Reads = {
  listLibraryCards: Effect.fn("v1.listLibraryCards")(function* (ctx, call) {
    const { cachedRelevance, cursor, gridPreview, limit, ...search } =
      (yield* contractQuery(
        "listLibraryCards",
        call.query
      )) as LibrarySearchInput & {
        cachedRelevance?: boolean;
        cursor?: string;
        gridPreview?: boolean;
        limit?: number;
      };
    const args = yield* decodeInput(searchCardsPaginatedArgs, {
      ...libraryAppArgs(search),
      paginationOpts: { cursor: cursor ?? null, numItems: limit ?? 50 },
      ...(cachedRelevance ? { useRelevanceScores: true } : {}),
    });
    const answer = Effect.gen(function* () {
      const page = yield* searchPaginated(ctx, args, attachGridFileUrls);
      const parsed = parseSearchQuery(search.q ?? "");
      const preview = gridPreview && !search.q && !search.folderQuery;
      const highlightMatches = yield* matchHighlights(
        ctx,
        page.page as unknown as CardDoc[],
        [parsed.text, ...parsed.phrases]
      );
      const didYouMean =
        search.q && !cursor && page.wordsMatched === false
          ? yield* suggestSpelling(ctx, search.q, (searchQuery) =>
              searchPaginated(
                ctx,
                {
                  ...args,
                  mode: "keyword",
                  paginationOpts: { cursor: null, numItems: 1 },
                  searchQuery,
                  sort: "newest",
                },
                unsigned
              ).pipe(Effect.map(({ wordsMatched }) => wordsMatched === true))
            )
          : Option.none<string>();
      const now = yield* Clock.currentTimeMillis;
      return v1Json(200, {
        items: page.page.map((card) => {
          const cardList = serializeListCard(
            ctx.env,
            card,
            call.url,
            now,
            ALL_INCLUDES
          );
          const listed = preview ? gridPreviewOf(cardList) : cardList;
          const highlightMatch = highlightMatches.get(card._id);
          return highlightMatch ? { ...listed, highlightMatch } : listed;
        }),
        pageInfo: {
          hasMore: !page.isDone,
          nextCursor: page.isDone ? null : page.continueCursor,
        },
        ...Option.match(didYouMean, {
          onNone: () => ({}),
          onSome: (suggestion) => ({ didYouMean: suggestion }),
        }),
      });
    });
    const { readCache } = ctx.vault;
    if (
      readCache &&
      !cursor &&
      !cachedRelevance &&
      search.sort !== "shuffle" &&
      !search.q?.trim() &&
      !search.folderQuery?.trim()
    ) {
      const key = JSON.stringify([
        ctx.teakUserId ?? null,
        new URL(call.url).origin,
        yield* signatureExpiry,
        call.query.toString(),
      ]);
      return yield* Effect.flatten(
        readCache.firstPage(key, Effect.exit(answer))
      );
    }
    return yield* answer;
  }),
};
