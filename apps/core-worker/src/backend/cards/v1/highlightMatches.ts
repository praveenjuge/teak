import {
  findHighlightMatch,
  type HighlightSearchMatch,
} from "@teak/shared/highlights/searchMatch";
import { asc, inArray } from "drizzle-orm";
import type { ReadContext } from "../../reads/context";
import { highlights } from "../../vault/schema";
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
  const rows = ctx.vault
    .select({
      cardId: highlights.cardId,
      id: highlights.id,
      note: highlights.note,
      quote: highlights.quote,
    })
    .from(highlights)
    .where(inArray(highlights.cardId, ids))
    .orderBy(asc(highlights.createdAt), asc(highlights.creationTime))
    .all();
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
