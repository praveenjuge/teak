import { filterLocalCards } from "@teak/shared";
import type { Doc } from "@teak/shared/model";

type FilterOptions = NonNullable<Parameters<typeof filterLocalCards>[1]>;
type ListedCard = Doc<"cards"> & { matchedByMeaning?: true };

/**
 * The cards in a search's results that only its meaning found. A word search
 * marks `matchedByMeaning` only on cards that don't hold every word, but a
 * `like:` or `mood:` search marks every card, words or none. So a marked card
 * is related when the words it was searched with aren't in the text the
 * client holds. That check never trusts the server for the words: a card
 * whose matching text the list leaves out (a PDF's or article's text) was
 * marked because that text doesn't hold them either.
 */
export function relatedOnlyCardIds(
  cards: readonly Doc<"cards">[],
  options: FilterOptions
): Set<string> {
  const ids = new Set<string>();
  const ownTextOnly = { ...options, textMatchedByServer: false };
  for (const card of cards as readonly ListedCard[]) {
    if (card.matchedByMeaning !== true) {
      continue;
    }
    const { matchedByMeaning: _mark, ...unmarked } = card;
    if (
      filterLocalCards([unmarked as Doc<"cards">], ownTextOnly).length === 0
    ) {
      ids.add(card._id);
    }
  }
  return ids;
}
