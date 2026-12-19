import { resolveLinkCardImage } from "../cards/linkCardImage";
import type { CardWithUrls } from "../cards/types";

// Whether the card's tile shows a picture, as its card body picks one.
const showsPicture = (card: CardWithUrls): boolean => {
  switch (card.type) {
    case "link":
      return resolveLinkCardImage(card, false) !== undefined;
    case "image":
      return Boolean(card.thumbnailUrl ?? card.compactUrl ?? card.fileUrl);
    case "video":
    case "document":
      return Boolean(card.thumbnailUrl);
    default:
      return false;
  }
};

/**
 * The cards whose pictures load eagerly at high priority: the first `count`
 * that show one among the first `within` cards (about the first screen at
 * five columns). Counting every card would spend the slots on notes and
 * leave the pictures below them lazy.
 */
export const priorityCardIds = (
  cards: readonly CardWithUrls[],
  count = 10,
  within = 20
): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const card of cards.slice(0, within)) {
    if (ids.size === count) {
      break;
    }
    if (showsPicture(card)) {
      ids.add(card.id);
    }
  }
  return ids;
};
