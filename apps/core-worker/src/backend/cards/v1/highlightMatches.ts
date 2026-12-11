import {
  findHighlightMatch,
  type HighlightSearchMatch,
} from "@teak/shared/highlights/searchMatch";
import type { ReadContext } from "../../reads/context";
import { vaultRows } from "../../vault/vaultSql";
import type { CardDoc } from "../finish";

/**
 * For a keyword search, the highlight each highlighted card matched, so its
 * card can show the passage.
 */
export const matchHighlights = (
  ctx: Pick<ReadContext, "vault">,
  items: CardDoc[],
  words: string[]
): Map<string, HighlightSearchMatch> => {
  const query = words.join(" ").trim();
  const ids = items
    .filter((card) => card.hasHighlights)
    .map((card) => card._id);
  const matches = new Map<string, HighlightSearchMatch>();
  if (!query || ids.length === 0) {
    return matches;
  }
  const rows = vaultRows<{
    cardId: string;
    id: string;
    note: string | null;
    quote: string;
  }>(
    ctx.vault.sql<{
      cardId: string;
      id: string;
      note: string | null;
      quote: string;
    }>`SELECT card_id AS "cardId", id, note, quote FROM highlights WHERE card_id IN ${ctx.vault.sql.in(ids)} ORDER BY created_at, creation_time`
  );
  for (const id of ids) {
    const match = findHighlightMatch(
      rows.filter((row) => row.cardId === id),
      query
    );
    if (match) {
      matches.set(id, match);
    }
  }
  return matches;
};
