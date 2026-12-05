import type { Doc } from "@teak/convex/_generated/dataModel";
import { parseSearchQuery } from "@teak/convex/shared/search/qualifiers";
import { RELEVANCE_CANDIDATE_LIMIT } from "@teak/convex/shared/search/relevance";
import {
  SEMANTIC_TOP_K,
  semanticRequestFor,
} from "@teak/convex/shared/search/semantic";
import { RELEVANCE_MAX_SCORE } from "@teak/files-protocol";
import { and, asc, eq } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import type { CardDoc } from "../../reads/cards/finish";
import {
  searchCardsPaginatedArgs,
  searchCardsPaginatedHandler,
} from "../../reads/search/paginated";
import { expandFolderSearch } from "../../reads/search/planner";
import {
  ensureRelevanceScores,
  fetchSemanticRanking,
  type SearchCacheWriter,
} from "../../reads/v1/cardSemantic";
import {
  cards,
  searchRelevanceResults,
  semanticSearchResults,
} from "../../vault/schema";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
} from "../account/context";
import type { WriteContext } from "../context";
import { spendLimit } from "../rateLimits";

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
      .where(and(eq(table.userId, ctx.teakUserId), eq(table.key, key)))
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
      userId: ctx.teakUserId,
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
      card?.userId === ctx.teakUserId &&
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
    userId: ctx.teakUserId,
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
    ctx.teakUserId,
    args.folderId,
    args.searchQuery,
    args.folderQuery
  );
  return view
    ? { request: semanticRequestFor(parseSearchQuery(view.searchQuery)) }
    : null;
};

const { paginationOpts: _paginationOpts, ...gridSearchFields } =
  searchCardsPaginatedArgs.shape;

export const SEARCH_ACTIONS: AccountWrites = {
  "search/semanticActions:requestSemanticResults": accountWrite(
    z.strictObject({
      searchQuery: z.string(),
      folderId: convexId().optional(),
      folderQuery: z.string().optional(),
    }),
    async (ctx, args) => {
      const search = semanticSearchFor(ctx, args);
      if (!search) {
        return { outcome: "skipped" };
      }
      const { outcome } = await fetchSemanticRanking(ctx.read, search.request, {
        cache: cacheWriter(ctx),
        timeoutMs: GRID_SEMANTIC_TIMEOUT_MS,
      });
      return { outcome };
    }
  ),
  "search/relevanceActions:requestRelevanceScores": accountWrite(
    z.strictObject(gridSearchFields),
    async (ctx, args) => {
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
          : await fetchSemanticRanking(ctx.read, search.request, {
              cache,
              timeoutMs: GRID_SEMANTIC_TIMEOUT_MS,
            });
      const page = await searchCardsPaginatedHandler(
        ctx.read,
        {
          ...args,
          sort: "relevance",
          useRelevanceScores: false,
          shuffleSeed: undefined,
          paginationOpts: { numItems: RELEVANCE_CANDIDATE_LIMIT, cursor: null },
        },
        // Candidates need no signed links.
        (_env, list) => Promise.resolve(list) as never
      );
      const { outcome } = await ensureRelevanceScores(ctx.read, {
        cache,
        candidates: page.page as unknown as CardDoc[],
        spentToken: semantic?.spentToken === true,
        text: search.request.text,
        timeoutMs: GRID_RELEVANCE_TIMEOUT_MS,
      });
      return { outcome };
    }
  ),
};
