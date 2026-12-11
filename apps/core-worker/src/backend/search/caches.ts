import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import { sha256Hex } from "@teak/shared/files/hash";
import type { Doc } from "@teak/shared/model";
import {
  type RelevanceScore,
  relevanceSearchKey,
} from "@teak/shared/search/relevance";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import type { ReadContext } from "../reads/context";
import { searchRelevanceResults, semanticSearchResults } from "../vault/schema";
import { asc, eq, orderBy, sql, whereClause } from "../vault/sqlExpr";
import { vaultDocument } from "../vault/vaultSql";

// The search caches a query reads and never fills: meaning rankings and
// relevance scores the Core Worker stored for a search, keyed by a hash of
// it. A query reads an entry whatever its expiry; cleanup removes them.

export type SemanticRanking = { cardId: string; score: number }[];

const firstEntry = <T>(
  ctx: Pick<ReadContext, "vault">,
  table: typeof semanticSearchResults | typeof searchRelevanceResults,
  key: string
): T | null =>
  vaultDocument<T>(
    ctx.vault,
    table as SQLiteTable,
    sql`${whereClause(eq(table.key, key))} ${orderBy(asc(table.creationTime), asc(table.id))} LIMIT ${1}`
  );

/** `cachedSemanticRanking`: a finished meaning ranking, or null. */
export const cachedSemanticRanking = (
  ctx: Pick<ReadContext, "vault">,
  cacheText: string
): Effect.Effect<SemanticRanking | null> =>
  Effect.promise(() =>
    sha256Hex(`${CARD_EMBEDDING_VERSION}\n${cacheText}`)
  ).pipe(
    Effect.map((key) => {
      const entry = firstEntry<Doc<"semanticSearchResults">>(
        ctx,
        semanticSearchResults,
        key
      );
      return entry && (entry.status ?? "ok") === "ok" ? entry.ranking : null;
    })
  );

/** `cachedRelevanceScores`: stored relevance scores for a search, or null. */
export const cachedRelevanceScores = (
  ctx: Pick<ReadContext, "vault">,
  text: string
): Effect.Effect<RelevanceScore[] | null> =>
  Effect.promise(() => relevanceSearchKey(text)).pipe(
    Effect.map(
      (key) =>
        firstEntry<Doc<"searchRelevanceResults">>(
          ctx,
          searchRelevanceResults,
          key
        )?.scores ?? null
    )
  );
