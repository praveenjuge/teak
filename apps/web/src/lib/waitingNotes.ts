import {
  cardMatchesSearchQuery,
  listsNewestFirst,
} from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";

// The notes saved offline that haven't synced yet, as the placeholder cards
// the lists show. A list that reads again meanwhile (the local copy answers
// it) doesn't know them, so they're put back on top of its first page.

let waiting: readonly ClientCard[] = [];

export const addWaitingNote = (note: ClientCard) => {
  waiting = [note, ...waiting];
};

/** They synced: the lists read the saved cards. */
export const clearWaitingNotes = () => {
  waiting = [];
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
  // While they sync, a note may be in the page already as its saved card.
  const arrived = (note: ClientCard) =>
    page.items.some(
      ({ content, createdAt }) =>
        content === note.content && createdAt >= note.createdAt
    );
  const shown = waiting.filter(
    (note) => cardMatchesSearchQuery(note, query) && !arrived(note)
  );
  return shown.length === 0
    ? page
    : { ...page, items: [...shown, ...page.items] };
};
