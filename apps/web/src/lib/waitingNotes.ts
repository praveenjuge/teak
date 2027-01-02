import {
  cardMatchesSearchQuery,
  listsNewestFirst,
} from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";

// The notes saved offline, or just before the connection went, as the
// placeholder cards the lists show. A list
// that reads again (the local copy answers it) doesn't know them, so they're
// put back on top of its first page until it holds the saved card instead.

/** How far this device's clock may run ahead of Teak's. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

let waiting: readonly ClientCard[] = [];

/** The cards of the notes that are saved, where the lists may lack them. */
const savedAs = new WeakMap<ClientCard, string>();

/** Whether `card` is what became of `note` once it synced. */
const isSaved = (note: ClientCard, card: ClientCard) =>
  card.id === savedAs.get(note) ||
  (card.createdAt >= note.createdAt - CLOCK_SLACK_MS &&
    (card.content === note.content ||
      card.url === note.content ||
      (card.contentIsExcerpt === true &&
        Boolean(card.content && note.content?.startsWith(card.content)))));

/** `cardId` is its card's, for a note that is saved already. */
export const addWaitingNote = (note: ClientCard, cardId?: string) => {
  if (cardId) {
    savedAs.set(note, cardId);
  }
  waiting = [note, ...waiting];
};

export const waitingNotes = () => waiting;

/** Drops `notes`; whether any was still shown. */
export const dropWaitingNotes = (notes: readonly ClientCard[]) => {
  const before = waiting.length;
  waiting = waiting.filter((note) => !notes.includes(note));
  return waiting.length < before;
};

/** A library list's first page with the waiting notes it shows. */
export const withWaitingNotes = <Page extends { items: ClientCard[] }>(
  page: Page,
  query: LibraryQuery
): Page => {
  if (
    waiting.length === 0 ||
    !listsNewestFirst(query.sort) ||
    query.q?.trim()
  ) {
    return page;
  }
  dropWaitingNotes(
    waiting.filter((note) => page.items.some((card) => isSaved(note, card)))
  );
  const shown = waiting.filter((note) => cardMatchesSearchQuery(note, query));
  return shown.length === 0
    ? page
    : { ...page, items: [...shown, ...page.items] };
};
