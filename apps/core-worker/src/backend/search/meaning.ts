import { buildCardSearchText } from "@teak/shared/search/searchText";
import { Effect } from "effect";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../reads/context";
import { cardSearchDocuments } from "../vault/schema";
import { inArray, sql, whereClause } from "../vault/sqlExpr";
import { vaultQuery } from "../vault/vaultSql";

export type MaybeMeaning = CardDoc & { matchedByMeaning?: true };

/**
 * Marks a page's cards that only the search's meaning found: `candidates`
 * are the ones meaning brought in, and one whose whole search text holds
 * every word anyway (`chair` in `armchair`, which the index's terms miss) is
 * a word match. The text is the index's own, so it has the transcript, image
 * text and highlights no client holds in full.
 */
export const markMeaning = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  cards: readonly CardDoc[],
  candidates: ReadonlySet<string>,
  holdsEveryWord: (searchableText: string) => boolean
): Effect.fn.Return<MaybeMeaning[]> {
  const ids = cards.flatMap(({ _id }) => (candidates.has(_id) ? [_id] : []));
  if (ids.length === 0) {
    return [...cards];
  }
  const d = cardSearchDocuments;
  const texts = new Map<string, string>();
  // A Durable Object's SQLite binds at most 100 values a statement.
  for (let start = 0; start < ids.length; start += 90) {
    for (const row of yield* vaultQuery<{ cardId: string; text: string }>(
      ctx.vault,
      sql`SELECT ${d.cardId} AS "cardId", ${d.searchableText} AS "text" FROM ${d} ${whereClause(inArray(d.cardId, ids.slice(start, start + 90)))}`
    )) {
      texts.set(row.cardId, row.text);
    }
  }
  return cards.map((card) =>
    candidates.has(card._id) &&
    !holdsEveryWord(texts.get(card._id) ?? buildCardSearchText(card))
      ? { ...card, matchedByMeaning: true }
      : card
  );
});
