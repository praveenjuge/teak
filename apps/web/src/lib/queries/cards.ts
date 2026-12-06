import type { SkipToken } from "@tanstack/react-query";
import { SEARCH_DEFAULT_CARD_LIMIT } from "@teak/shared";
import { api } from "@teak/shared/appApi";
import { appPages, type PageQueryArgs, queryFactory } from "../appQueries";

/** How many cards a page of the library holds. */
export const LIBRARY_PAGE_SIZE = SEARCH_DEFAULT_CARD_LIMIT;

type SearchArgs = PageQueryArgs<typeof api.cards.searchCardsPaginated>;

/** Reads of cards, their links and their processing. */
export const cardQueries = {
  /** The library's grid and every card list, a page at a time. */
  search: (args: SearchArgs | SkipToken, numItems = LIBRARY_PAGE_SIZE) =>
    appPages(api.cards.searchCardsPaginated, args, numItems),
  card: queryFactory(api.cards.getCard),
  byUrlId: queryFactory(api.cards.getCardByUrlId),
  backlinks: queryFactory(api.cards.getCardBacklinks),
  linkTargets: queryFactory(api.cards.getCardLinkTargets),
  pinned: queryFactory(api.cards.getPinnedCards),
  topSites: queryFactory(api.cards.listTopSites),
  similarAnchor: queryFactory(api.cards.similarAnchorSummary),
  trashCount: queryFactory(api.cards.trashCount),
  viewHasHiddenCards: queryFactory(api.cards.viewHasHiddenCards),
  highlights: queryFactory(api.highlight.highlights.listForCard),
  linkCheck: queryFactory(api.card.linkCheck.getLinkCheck),
  linkPaste: queryFactory(api.card.pasteLinks.getLinkPaste),
  vaultSetup: queryFactory(api.card.vaultSetup.getVaultSetup),
};
