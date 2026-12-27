import { Effect } from "effect";
import { appCall } from "@/lib/appApi";
import type { CardsSearchQueryArgs } from "@/lib/cardsSearchState";
import type { ClientCard } from "@/lib/cardTypes";
import { libraryQuery } from "@/lib/librarySearch";
import type { V1Failure } from "@/lib/v1Errors";
import type { CardWithUrls } from "../cards/types";

export type RevisitCard = CardWithUrls & Pick<ClientCard, "createdAt">;

export interface RevisitDeal {
  cards: RevisitCard[];
  /** No card in the view is left to deal after these. */
  exhausted: boolean;
}

/** The view a deck comes from: the library's search, without its order. */
const deckView = (args: CardsSearchQueryArgs) => {
  const {
    archived: _archived,
    cachedRelevance: _cachedRelevance,
    excludePinned: _excludePinned,
    gridPreview: _gridPreview,
    shuffleSeed: _shuffleSeed,
    sort: _sort,
    trashed: _trashed,
    ...view
  } = libraryQuery(args);
  return view;
};

/**
 * What is left of today's deck, or the next one once every card of it was
 * kept or archived. Teak picks the cards, so each device shows the same ones.
 */
export const dealRevisitCards = (
  args: CardsSearchQueryArgs,
  { seen, startOver }: { seen: readonly string[]; startOver: boolean }
): Effect.Effect<RevisitDeal, V1Failure> =>
  appCall("dealRevisitDeck", {
    body: {
      ...deckView(args),
      seen: [...seen],
      startOver,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  }).pipe(
    Effect.map(({ hasMore, items }) => ({
      cards: items as RevisitCard[],
      exhausted: !hasMore,
    }))
  );
