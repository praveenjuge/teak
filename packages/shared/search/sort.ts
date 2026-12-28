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

export interface OrderedCard extends SavedCard {
  _id: string;
  openedAt?: number;
  title: string;
  updatedAt: number;
  urlHost?: string;
}

/** Made on the first name comparison, so it doesn't slow every start. */
let collator: Intl.Collator | undefined;

const compareNames = (left: string, right: string): number => {
  collator ??= new Intl.Collator("en", {
    numeric: true,
    sensitivity: "base",
  });
  return collator.compare(left, right);
};

/** Newest saved first, then ID: every order's last word, so pages never shuffle. */
const newestFirst = (left: OrderedCard, right: OrderedCard): number =>
  compareCardsBySavedAt(left, right, "newest") ||
  Number(left._id > right._id) - Number(left._id < right._id);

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
    order = compareNames(left.title.trim(), right.title.trim());
  } else if (sort === "site") {
    if (left.urlHost && right.urlHost) {
      order = compareNames(left.urlHost, right.urlHost);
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
