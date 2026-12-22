import { SEARCH_MAX_OFFSET, SEARCH_MAX_PAGE_SIZE } from "@teak/shared";
import { Effect } from "effect";
import { appCall } from "@/lib/appApi";
import type { CardsSearchQueryArgs } from "@/lib/cardsSearchState";
import type { ClientCard } from "@/lib/cardTypes";
import { libraryQuery } from "@/lib/librarySearch";
import type { CardWithUrls } from "../cards/types";

export type RevisitCard = CardWithUrls & Pick<ClientCard, "createdAt">;

export const REVISIT_DECK_SIZE = 20;

export const REVISIT_WALK_LIMIT = SEARCH_MAX_OFFSET;

export const REVISIT_MAX_REQUESTS = 60;

export interface RevisitPage {
  continueCursor: string | null;
  isDone: boolean;
  page: RevisitCard[];
}

export type LoadRevisitPage = (
  cursor: string | null
) => Effect.Effect<RevisitPage, unknown>;

export interface RevisitDeal {
  cards: RevisitCard[];
  exhausted: boolean;
}

export const dealRevisitCards = (
  loadPage: LoadRevisitPage,
  seen: ReadonlySet<string>
): Effect.Effect<RevisitDeal, unknown> =>
  Effect.gen(function* () {
    const cards: RevisitCard[] = [];
    const dealt = new Set<string>();
    let cursor: string | null = null;
    let scanned = 0;
    for (
      let requests = 0;
      scanned < REVISIT_WALK_LIMIT && requests < REVISIT_MAX_REQUESTS;
      requests += 1
    ) {
      const { continueCursor, isDone, page }: RevisitPage =
        yield* loadPage(cursor);
      for (const [index, card] of page.entries()) {
        scanned += 1;
        if (seen.has(card.id) || dealt.has(card.id)) {
          continue;
        }
        dealt.add(card.id);
        cards.push(card);
        if (cards.length === REVISIT_DECK_SIZE) {
          const lastOfView = isDone && index === page.length - 1;
          return { cards, exhausted: lastOfView };
        }
      }
      if (isDone || continueCursor === null) {
        return { cards, exhausted: true };
      }
      cursor = continueCursor;
    }
    return { cards, exhausted: true };
  });

/** Reads the view that `args` describe, a page at a time. */
export const loadRevisitPage =
  (args: CardsSearchQueryArgs): LoadRevisitPage =>
  (cursor) =>
    appCall("listLibraryCards", {
      query: {
        ...libraryQuery(args),
        limit: SEARCH_MAX_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      },
    }).pipe(
      Effect.map(({ items, pageInfo }) => ({
        continueCursor: pageInfo.nextCursor,
        isDone: !pageInfo.hasMore,
        page: items as RevisitCard[],
      }))
    );
