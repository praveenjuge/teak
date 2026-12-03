import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  type RelevanceScore,
  relevanceSearchKey,
} from "@teak/convex/shared/search/relevance";
import { CARD_EMBEDDING_VERSION, sha256Hex } from "@teak/files-protocol";
import { and, asc, eq } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  searchRelevanceResults,
  semanticSearchResults,
} from "../../vault/schema";
import type { ReadContext } from "../context";
import { documentFrom } from "../documents";

// The search caches a query reads and never fills: meaning rankings and
// relevance scores the Core Worker stored for a search, keyed by a hash of
// it (`search/semanticCache.ts`, `search/relevanceCache.ts` on Convex). As
// there, a query reads an entry whatever its expiry; cleanup removes them.

export type SemanticRanking = { cardId: string; score: number }[];

const firstEntry = <T>(
  ctx: Pick<ReadContext, "vault">,
  table: typeof semanticSearchResults | typeof searchRelevanceResults,
  userId: string,
  key: string
): T | null =>
  documentFrom<T>(
    table as SQLiteTable,
    ctx.vault
      .select()
      .from(table)
      .where(and(eq(table.userId, userId), eq(table.key, key)))
      .orderBy(asc(table.creationTime), asc(table.id))
      .limit(1)
      .values()
  );

/** `readSemanticRanking`: a finished meaning ranking, or null. */
export const readSemanticRanking = async (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  cacheText: string
): Promise<SemanticRanking | null> => {
  const entry = firstEntry<Doc<"semanticSearchResults">>(
    ctx,
    semanticSearchResults,
    userId,
    await sha256Hex(`${CARD_EMBEDDING_VERSION}\n${cacheText}`)
  );
  return entry && (entry.status ?? "ok") === "ok" ? entry.ranking : null;
};

/** `readRelevanceScores`: stored relevance scores for a search, or null. */
export const readRelevanceScores = async (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  text: string
): Promise<RelevanceScore[] | null> =>
  firstEntry<Doc<"searchRelevanceResults">>(
    ctx,
    searchRelevanceResults,
    userId,
    await relevanceSearchKey(text)
  )?.scores ?? null;
