import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import {
  type RelevanceScore,
  relevanceSearchKey,
} from "@teak/shared/search/relevance";
import { Effect } from "effect";
import { sha256Hex } from "../../services/crypto";
import type { Doc } from "../documents/model";
import type { ReadContext } from "../reads/context";
import type { AnyTable } from "../schema/table";
import { searchRelevanceResults, semanticSearchResults } from "../vault/schema";
import { asc, eq, orderBy, sql, whereClause } from "../vault/sqlExpr";
import { vaultDocument } from "../vault/vaultSql";
import type { VaultDoc } from "../writes/store";

// The search caches a query reads and never fills: meaning rankings and
// relevance scores `CORE` stored for a search, keyed by a hash of
// it. A query reads an entry whatever its expiry; cleanup removes them.

export type SemanticRanking = { cardId: string; score: number }[];

const firstEntry = <T extends VaultDoc>(
  ctx: Pick<ReadContext, "vault">,
  table: typeof semanticSearchResults | typeof searchRelevanceResults,
  key: string
): Effect.Effect<T | null> =>
  vaultDocument<T>(
    ctx.vault,
    table as AnyTable,
    sql`${whereClause(eq(table.key, key))} ${orderBy(asc(table.creationTime), asc(table.id))} LIMIT ${1}`
  );

export const cachedSemanticRanking = (
  ctx: Pick<ReadContext, "vault">,
  cacheText: string
): Effect.Effect<SemanticRanking | null> =>
  sha256Hex(`${CARD_EMBEDDING_VERSION}\n${cacheText}`).pipe(
    Effect.flatMap(
      Effect.fnUntraced(function* (key) {
        const entry = yield* firstEntry<Doc<"semanticSearchResults">>(
          ctx,
          semanticSearchResults,
          key
        );
        return entry && (entry.status ?? "ok") === "ok" ? entry.ranking : null;
      })
    )
  );

export const cachedRelevanceScores = (
  ctx: Pick<ReadContext, "vault">,
  text: string
): Effect.Effect<RelevanceScore[] | null> =>
  Effect.promise(() => relevanceSearchKey(text)).pipe(
    Effect.flatMap(
      Effect.fnUntraced(function* (key) {
        return (
          (yield* firstEntry<Doc<"searchRelevanceResults">>(
            ctx,
            searchRelevanceResults,
            key
          ))?.scores ?? null
        );
      })
    )
  );
