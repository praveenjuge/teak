import { cardDisplayTitle } from "@teak/shared/cardTitle";
import {
  type CardOrderSort,
  compareCardsByOrder,
} from "@teak/shared/search/sort";
import type { CardDoc } from "../../cards/finish";

// `sort=title|site|updated|opened` on the library grid and `/v1/cards`: the
// lists page by saved date, so these read every match newest first (up to
// the limit), put them in order and page by position.

/** How many matching cards one of these sorts orders at most. */
export const ORDERED_SORT_CARD_LIMIT = 5000;

/** `cards` in `sort`'s order; ties go newest saved first. */
export const orderCards = <T extends CardDoc>(
  cards: readonly T[],
  sort: CardOrderSort
): T[] =>
  cards
    .map((card) => ({
      card,
      key: { ...card, title: sort === "title" ? cardDisplayTitle(card) : "" },
    }))
    .sort((left, right) => compareCardsByOrder(left.key, right.key, sort))
    .map(({ card }) => card);
