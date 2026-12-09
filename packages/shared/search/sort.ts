/** Sorts the server orders in full before paging: the card list's own order, not a saved date. */
export const CARD_ORDER_SORTS = ["title", "site", "updated", "opened"] as const;

export type CardOrderSort = (typeof CARD_ORDER_SORTS)[number];

export const CARD_LIST_SORTS = [
  "newest",
  "oldest",
  "relevance",
  "shuffle",
  ...CARD_ORDER_SORTS,
] as const;

export type CardListSort = (typeof CARD_LIST_SORTS)[number];

export const isCardOrderSort = (value: unknown): value is CardOrderSort =>
  (CARD_ORDER_SORTS as readonly unknown[]).includes(value);

export const normalizeCardListSort = (value: unknown): CardListSort => {
  if (
    value === "oldest" ||
    value === "relevance" ||
    value === "shuffle" ||
    isCardOrderSort(value)
  ) {
    return value;
  }
  return "newest";
};

export const keepsServerOrder = (sort: CardListSort | undefined): boolean =>
  sort === "shuffle" || sort === "relevance" || isCardOrderSort(sort);

/**
 * When a card was last saved: `savedAt`, which a re-save moves, or
 * `createdAt` on a row written before `savedAt` existed.
 */
export const savedAtOf = (card: {
  createdAt: number;
  savedAt?: number;
}): number => card.savedAt ?? card.createdAt;

interface SavedCard {
  _creationTime: number;
  createdAt: number;
  savedAt?: number;
}

export const compareCardsBySavedAt = (
  left: SavedCard,
  right: SavedCard,
  sort: CardListSort
): number => {
  const byDate =
    savedAtOf(left) - savedAtOf(right) ||
    left._creationTime - right._creationTime;
  return sort === "oldest" ? byDate : -byDate;
};

/** What `compareCardsByOrder` reads from a card, with the title Teak shows it under. */
export interface OrderedCard extends SavedCard {
  _id: string;
  openedAt?: number;
  title: string;
  updatedAt: number;
  urlHost?: string;
}

// Case, accents and digits as numbers: "Élan" beside "elan", "Item 2" before "Item 10".
const collator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

/** Newest saved first, then ID: every order's last word, so pages never shuffle. */
const newestFirst = (left: OrderedCard, right: OrderedCard): number =>
  compareCardsBySavedAt(left, right, "newest") ||
  Number(left._id > right._id) - Number(left._id < right._id);

/** A time sort: latest first, cards without the time last. */
const latestFirst = (left?: number, right?: number): number => {
  if (left === right) {
    return 0;
  }
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  return right - left;
};

/**
 * `title`: A–Z by the title Teak shows; `site`: sites A–Z, cards without
 * one last; `updated`: last edited first; `opened`: last opened first,
 * never-opened cards last. Ties go newest saved first.
 */
export const compareCardsByOrder = (
  left: OrderedCard,
  right: OrderedCard,
  sort: CardOrderSort
): number => {
  let order = 0;
  if (sort === "title") {
    order = collator.compare(left.title.trim(), right.title.trim());
  } else if (sort === "site") {
    if (left.urlHost && right.urlHost) {
      order = collator.compare(left.urlHost, right.urlHost);
    } else if (left.urlHost || right.urlHost) {
      order = left.urlHost ? -1 : 1;
    }
  } else if (sort === "updated") {
    order = latestFirst(left.updatedAt, right.updatedAt);
  } else {
    order = latestFirst(left.openedAt, right.openedAt);
  }
  return order || newestFirst(left, right);
};
