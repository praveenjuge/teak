import { RELEVANCE_MAX_SCORE } from "@teak/shared/files/decisions";
import type { Doc } from "@teak/shared/model";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { RELEVANCE_CANDIDATE_LIMIT } from "@teak/shared/search/relevance";
import {
  SEMANTIC_TOP_K,
  semanticRequestFor,
} from "@teak/shared/search/semantic";
import { asc, eq } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { Effect, Schema } from "effect";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
} from "../account/context";
import type { CardDoc } from "../cards/finish";
import {
  relevanceScores,
  type SearchCacheWriter,
  semanticRanking,
} from "../cards/v1/cardSemantic";
import { DocumentId } from "../reads/appApi";
import {
  cards,
  searchRelevanceResults,
  semanticSearchResults,
} from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { spendLimit } from "../writes/rateLimits";
import {
  searchCardsPaginatedArgs,
  searchPaginated,
  unsigned,
} from "./paginated";
import { expandFolderSearch } from "./planner";

// The app's search actions (`search/semanticActions.ts`,
// `search/relevanceActions.ts`): the web, Apple and Android apps call them
// beside their card query, and each fills the cache that query reads (the
// meaning ranking, the best-match scores) from the Core Worker, spending the
// caller's `semanticSearch` token, the exact per-user quota, in their vault.

const SEMANTIC_CACHE_TTL_MS = 10 * 60 * 1000;
const SEMANTIC_PENDING_TTL_MS = 15 * 1000;
const RELEVANCE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SCORES_PER_SEARCH = RELEVANCE_CANDIDATE_LIMIT * 8;
const GRID_RELEVANCE_TIMEOUT_MS = 3000;
const GRID_SEMANTIC_TIMEOUT_MS = 5000;

type CacheTable = typeof searchRelevanceResults | typeof semanticSearchResults;

/** `findCachedResult`. */
const findEntry = <T>(
  ctx: WriteContext,
  table: CacheTable,
  key: string
): T | null =>
  ctx.docs.decode<T>(
    table as SQLiteTable,
    ctx.docs
      .select(table as SQLiteTable)
      .where(eq(table.key, key))
      .orderBy(asc(table.creationTime), asc(table.id))
      .limit(1)
      .values()
  )[0] ?? null;

/** `writeCachedResult`. */
const writeEntry = (
  ctx: WriteContext,
  table: CacheTable,
  existing: { _id: string } | null,
  row: Record<string, unknown>
) => {
  if (existing) {
    ctx.docs.replace(table as SQLiteTable, existing._id, row);
  } else {
    ctx.docs.insert(table as SQLiteTable, row);
  }
};

/** `storeRanking`. */
const storeRanking = (
  ctx: WriteContext,
  key: string,
  matches: { id: string; score: number }[],
  pending: boolean
) => {
  const ranking = matches
    .slice(0, SEMANTIC_TOP_K)
    .filter((match) => Number.isFinite(match.score))
    .map((match) => ({ cardId: match.id, score: match.score }));
  writeEntry(
    ctx,
    semanticSearchResults,
    findEntry(ctx, semanticSearchResults, key),
    {
      key,
      ...(pending ? { status: "pending" } : {}),
      ranking: pending ? [] : ranking,
      createdAt: ctx.now,
      expiresAt:
        ctx.now + (pending ? SEMANTIC_PENDING_TTL_MS : SEMANTIC_CACHE_TTL_MS),
    }
  );
  return ranking;
};

/** `storeScores`: false while the account is being deleted. */
const storeScores = (
  ctx: WriteContext,
  key: string,
  scores: { cardId: string; cardUpdatedAt: number; score: number }[]
) => {
  if (ctx.account.deleting) {
    return false;
  }
  const fresh = new Map<string, (typeof scores)[number]>();
  for (const entry of scores) {
    const card = ctx.docs.get<CardDoc>(cards, entry.cardId);
    if (
      card &&
      Number.isFinite(entry.score) &&
      entry.score >= 0 &&
      entry.score <= RELEVANCE_MAX_SCORE
    ) {
      fresh.set(entry.cardId, entry);
    }
  }
  const existing = findEntry<Doc<"searchRelevanceResults">>(
    ctx,
    searchRelevanceResults,
    key
  );
  writeEntry(ctx, searchRelevanceResults, existing, {
    key,
    scores: [
      ...fresh.values(),
      ...(existing?.scores ?? []).filter((entry) => !fresh.has(entry.cardId)),
    ].slice(0, MAX_SCORES_PER_SEARCH),
    createdAt: existing?.createdAt ?? ctx.now,
    expiresAt: ctx.now + RELEVANCE_CACHE_TTL_MS,
  });
  return true;
};

/** The cache writes a search action makes, each a write of its own. */
const cacheWriter = (ctx: AccountContext): SearchCacheWriter => ({
  spend: () =>
    ctx.vault((w) => spendLimit(w, "semanticSearch", { key: w.teakUserId }).ok),
  storeRanking: (key, matches, pending) =>
    ctx.vault((w) => storeRanking(w, key, matches, pending)),
  storeScores: (key, scores) => ctx.vault((w) => storeScores(w, key, scores)),
});

/** `semanticSearchFor`: the caller's meaning request, or null. */
const semanticSearchFor = (
  ctx: AccountContext,
  args: { folderId?: string; folderQuery?: string; searchQuery: string }
) => {
  if (!ctx.teakUserId) {
    return null;
  }
  const view = expandFolderSearch(
    ctx.read,
    args.folderId,
    args.searchQuery,
    args.folderQuery
  );
  return view
    ? { request: semanticRequestFor(parseSearchQuery(view.searchQuery)) }
    : null;
};

const { paginationOpts: _paginationOpts, ...gridSearchFields } =
  searchCardsPaginatedArgs.fields;

export const SEARCH_ACTIONS: AccountWrites = {
  "search/semanticActions:requestSemanticResults": accountWrite(
    Schema.Struct({
      searchQuery: Schema.String,
      folderId: Schema.optional(DocumentId),
      folderQuery: Schema.optional(Schema.String),
    }),
    Effect.fn("search.requestSemanticResults")(function* (ctx, args) {
      const search = semanticSearchFor(ctx, args);
      if (!search) {
        return { outcome: "skipped" };
      }
      const { outcome } = yield* semanticRanking(ctx.read, search.request, {
        cache: cacheWriter(ctx),
        timeoutMs: GRID_SEMANTIC_TIMEOUT_MS,
      });
      return { outcome };
    })
  ),
  "search/relevanceActions:requestRelevanceScores": accountWrite(
    Schema.Struct(gridSearchFields),
    Effect.fn("search.requestRelevanceScores")(function* (ctx, args) {
      const search = semanticSearchFor(ctx, {
        searchQuery: args.searchQuery ?? "",
        ...(args.folderId ? { folderId: args.folderId } : {}),
        ...(args.folderQuery === undefined
          ? {}
          : { folderQuery: args.folderQuery }),
      });
      if (search?.request?.kind !== "text") {
        return { outcome: "skipped" };
      }
      const cache = cacheWriter(ctx);
      const semantic =
        args.mode === "keyword"
          ? null
          : yield* semanticRanking(ctx.read, search.request, {
              cache,
              timeoutMs: GRID_SEMANTIC_TIMEOUT_MS,
            });
      const page = yield* searchPaginated(
        ctx.read,
        {
          ...args,
          sort: "relevance",
          useRelevanceScores: false,
          shuffleSeed: undefined,
          paginationOpts: { numItems: RELEVANCE_CANDIDATE_LIMIT, cursor: null },
        },
        // Candidates need no signed links.
        unsigned
      );
      const { outcome } = yield* relevanceScores(ctx.read, {
        cache,
        candidates: page.page as unknown as CardDoc[],
        spentToken: semantic?.spentToken === true,
        text: search.request.text,
        timeoutMs: GRID_RELEVANCE_TIMEOUT_MS,
      });
      return { outcome };
    })
  ),
};
