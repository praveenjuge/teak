import { CARD_LIST_INCLUDES } from "@teak/api/contract";
import {
  RecordRevisitedRequest,
  RevisitDeckRequest,
} from "@teak/api/schemas/cardHelpers";
import { REVISIT_DECK_SIZE } from "@teak/shared/revisit";
import { SEARCH_MAX_PAGE_SIZE } from "@teak/shared/search/constants";
import { Effect } from "effect";
import { decodeInput } from "../../reads/v1/appBacked";
import { v1Json } from "../../reads/v1/envelope";
import { loadCards } from "../../search/common";
import type { SearchPage } from "../../search/keywordPage";
import { searchPaginated, unsigned } from "../../search/paginated";
import { cards } from "../../vault/schema";
import { vaultWrite } from "../../writes/run";
import { attachGridFileUrls, type CardDoc, finishedCards } from "../finish";
import {
  type DayDeck,
  deckOfDay,
  isDueRevisit,
  lastSeenAt,
  localDay,
  readRevisitDecks,
  seedOfDay,
  writeRevisitDeck,
} from "../revisitDecks";
import { libraryAppArgs } from "./cardLibrary";
import { serializeListCard } from "./cardSerialize";
import { loadCard, type V1Write, type V1WriteCall } from "./writes";

// Revisit: one deck a day for each view, dealt here so every device shows the
// same cards and one kept on a phone is gone from the laptop too.

type RevisitView = Omit<
  typeof RevisitDeckRequest.Type,
  "seen" | "startOver" | "timeZone"
>;

/** Pages read to fill a deck, so a view that filters most cards out ends. */
const MAX_WALK_PAGES = 50;

/** Another device dealing at the same moment makes this one look again. */
const MAX_DEALS = 3;

/**
 * The view's name in the day's decks. A smart folder's search is left out:
 * the web app sends it with the folder and the phones don't.
 */
const viewKey = ({
  folderQuery: _folderQuery,
  mode: _mode,
  ...view
}: RevisitView) =>
  JSON.stringify(
    Object.entries(view)
      .filter(([, value]) => value !== undefined && value !== false)
      .map(([name, value]) => [
        name,
        Array.isArray(value) ? [...value].sort() : value,
      ])
      .sort(([left], [right]) => String(left).localeCompare(String(right)))
  );

/**
 * The next cards of the view: walks it in the day's shuffled order for cards
 * due a visit, and only when it runs out takes the rest, longest unseen first.
 */
const pickCards = Effect.fn("revisit.pickCards")(function* (
  call: V1WriteCall,
  view: RevisitView,
  day: string,
  dealt: ReadonlySet<string>
) {
  const { now } = call.prepare;
  const due = new Set<string>();
  const recent = new Map<string, number>();
  let cursor: string | null = null;
  for (let pages = 0; pages < MAX_WALK_PAGES; pages += 1) {
    const read: SearchPage = yield* searchPaginated(
      call.read,
      {
        ...libraryAppArgs({
          ...view,
          shuffleSeed: seedOfDay(day),
          sort: "shuffle",
        }),
        paginationOpts: { cursor, numItems: SEARCH_MAX_PAGE_SIZE },
      },
      unsigned
    );
    for (const card of read.page) {
      if (dealt.has(card._id)) {
        continue;
      }
      if (isDueRevisit(card, now)) {
        due.add(card._id);
      } else {
        recent.set(card._id, lastSeenAt(card));
      }
    }
    cursor = read.isDone ? null : read.continueCursor;
    if (cursor === null || due.size > REVISIT_DECK_SIZE) {
      break;
    }
  }
  const ids = [
    ...due,
    ...[...recent]
      .sort(([, left], [, right]) => left - right)
      .map(([id]) => id),
  ];
  return {
    hasMore: ids.length > REVISIT_DECK_SIZE || cursor !== null,
    ids: ids.slice(0, REVISIT_DECK_SIZE),
  };
});

/** The dealt cards nobody has kept, archived or trashed since. */
const cardsLeft = Effect.fnUntraced(function* (
  call: V1WriteCall,
  view: RevisitView,
  deck: DayDeck,
  seen: ReadonlySet<string>
) {
  // Only a search, tag or folder can deal a hidden card.
  const showsHidden = Boolean(view.q || view.tag || view.folder);
  const dealt = yield* loadCards(
    call.read,
    deck.ids.filter((id) => !seen.has(id))
  );
  return dealt.filter(
    (card) =>
      !(card.isDeleted || card.isArchived) &&
      (showsHidden || !card.isHidden) &&
      (card.revisitedAt ?? 0) < deck.since
  );
});

interface Deal {
  cards: CardDoc[];
  hasMore: boolean;
}

const deal = Effect.fn("revisit.deal")(function* (
  call: V1WriteCall,
  { seen = [], startOver, timeZone, ...view }: typeof RevisitDeckRequest.Type
) {
  const { now } = call.prepare;
  const today = localDay(timeZone, now);
  const name = viewKey(view);
  const shown = new Set(seen);
  let dealt: Deal = { cards: [], hasMore: false };
  for (let attempt = 0; attempt < MAX_DEALS; attempt += 1) {
    const stored = yield* readRevisitDecks(call.read.vault);
    const { day, deck, others } = deckOfDay(stored, today, name);
    const current = startOver ? undefined : deck;
    if (current) {
      const left = yield* cardsLeft(call, view, current, shown);
      if (left.length > 0) {
        return { cards: left, hasMore: current.hasMore };
      }
    }
    const before = current?.ids ?? [];
    const next = yield* pickCards(
      call,
      view,
      day,
      new Set(startOver ? [] : [...before, ...seen])
    );
    dealt = {
      cards: yield* loadCards(call.read, next.ids),
      hasMore: next.hasMore,
    };
    if (next.ids.length === 0) {
      return dealt;
    }
    const kept = yield* vaultWrite(
      call.stores,
      call.prepare,
      Effect.fnUntraced(function* (ctx) {
        if ((yield* readRevisitDecks(ctx.vault)) !== stored) {
          return false;
        }
        yield* writeRevisitDeck(ctx.vault, day, others, {
          hasMore: next.hasMore,
          ids: [...before, ...next.ids],
          since: current?.since ?? now,
          view: name,
        });
        return true;
      })
    );
    if (kept) {
      return dealt;
    }
  }
  return dealt;
});

/** POST /v1/cards/revisit: what is left of today's deck, or the next one. */
export const dealRevisitDeck: V1Write = Effect.fn("v1.dealRevisitDeck")(
  function* (call) {
    const request = yield* decodeInput(RevisitDeckRequest, call.body);
    const { cards: dealt, hasMore } = yield* deal(call, request);
    const { env } = call.read;
    const finished = yield* finishedCards(call.read, dealt, attachGridFileUrls);
    const includes = new Set(CARD_LIST_INCLUDES);
    return v1Json(200, {
      items: finished.map((card) =>
        serializeListCard(env, card, call.url, call.prepare.now, includes)
      ),
      hasMore,
    });
  }
);

/** POST /v1/cards/{cardId}/revisited: a card kept in Revisit, or un-kept. */
export const recordCardRevisited: V1Write = Effect.fn("v1.recordCardRevisited")(
  function* (call) {
    const { kept } = yield* decodeInput(RecordRevisitedRequest, call.body);
    const card = yield* loadCard(call);
    yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      ctx.docs.patch(cards, card._id, {
        revisitedAt: kept ? ctx.now : undefined,
      })
    );
    return { status: 204, body: null };
  }
);
