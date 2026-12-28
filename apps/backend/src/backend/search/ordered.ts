import { cardDisplayTitle } from "@teak/shared/cards/cardTitle";
import {
  type CardOrderSort,
  compareCardsByOrder,
} from "@teak/shared/search/sort";
import type { CardDoc } from "../cards/finish";

export const ORDERED_SORT_CARD_LIMIT = 5000;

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
