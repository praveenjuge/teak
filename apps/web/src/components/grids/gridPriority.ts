import type { CardType } from "@teak/shared/constants";

// Tiles that show a picture: link previews, images, video posters and
// document thumbnails. Notes, quotes, audio and palettes load nothing.
const PICTURE_TYPES: ReadonlySet<CardType> = new Set([
  "document",
  "image",
  "link",
  "video",
]);

/**
 * The cards whose pictures load eagerly at high priority: the first `count`
 * that show one among the first `within` cards (about the first screen at
 * five columns). Counting every card would spend the slots on notes and
 * leave the pictures below them lazy.
 */
export const priorityCardIds = (
  cards: readonly { id: string; type: CardType }[],
  count = 10,
  within = 20
): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const card of cards.slice(0, within)) {
    if (ids.size === count) {
      break;
    }
    if (PICTURE_TYPES.has(card.type)) {
      ids.add(card.id);
    }
  }
  return ids;
};
