import { cardMatchesSearchQuery } from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";
import { withPinnedFirst } from "./pinnedCards";

// The edits made offline that haven't synced. A read meanwhile, from the
// server or the local copy, answers the card as it was before them: shown like
// that, the next edit would start from the old text and the first one be lost.

export interface CardsEdit {
  readonly cardIds: readonly string[];
  /** The card after the edit; null for one it doesn't change. */
  readonly edit: (card: ClientCard, now: number) => ClientCard | null;
}

export type HeldCards = (cardId: string) => ClientCard | undefined;

export interface WaitingEdit extends CardsEdit {
  readonly madeAt: number;
}

let waiting: readonly WaitingEdit[] = [];

export const addWaitingEdit = (edit: CardsEdit, madeAt: number) => {
  waiting = [...waiting, { ...edit, madeAt }];
};

/** The same array until an edit joins or goes. */
export const waitingEdits = () => waiting;

export const dropWaitingEdits = (edits: readonly WaitingEdit[]) => {
  waiting = waiting.filter((edit) => !edits.includes(edit));
};

/** Whether an edit of one of these cards must wait behind another. */
export const waitsToSync = (cardIds: readonly string[]) =>
  waiting.some((edit) => edit.cardIds.some((id) => cardIds.includes(id)));

/** `card` with `edits`, in the order they were made. */
export const withEdits = (
  card: ClientCard,
  edits: readonly WaitingEdit[]
): ClientCard =>
  edits.reduce(
    (now, { cardIds, edit, madeAt }) =>
      cardIds.includes(now.id) ? (edit(now, madeAt) ?? now) : now,
    card
  );

/**
 * The pinned row's `cards` with `edits`. The library's other lists leave a
 * pinned card to the row, so one the server doesn't know is pinned would show
 * nowhere: it comes from `held`, the cards as this page has them.
 */
const pinnedWithEdits = (
  cards: readonly ClientCard[],
  edits: readonly WaitingEdit[],
  held: HeldCards
): ClientCard[] => {
  let row = [...cards];
  for (const { cardIds, edit, madeAt } of edits) {
    for (const id of cardIds) {
      const pinned = row.find((card) => card.id === id);
      const card = pinned ?? held(id);
      const next =
        card && edit({ ...card, isPinned: pinned !== undefined }, madeAt);
      if (!next) {
        continue;
      }
      if (!next.isPinned) {
        row = row.filter((other) => other.id !== id);
      } else if (pinned) {
        row = row.map((other) => (other.id === id ? next : other));
      } else {
        row = withPinnedFirst(row, next);
      }
    }
  }
  return row;
};

/**
 * The server's `answer` to a read of cards, with the edits it can't know of:
 * those waiting as it was asked (`asked`) and those made since. `held` finds a
 * card this page has.
 */
export const answerWithEdits = (
  operationId: string,
  input: object,
  answer: unknown,
  asked: readonly WaitingEdit[],
  held: HeldCards
): unknown => {
  const edits = [
    ...asked.filter((edit) => !waiting.includes(edit)),
    ...waiting,
  ];
  if (edits.length === 0 || !answer) {
    return answer;
  }
  if (operationId === "getCard") {
    return withEdits(answer as ClientCard, edits);
  }
  if (operationId !== "listLibraryCards" && operationId !== "listCards") {
    return answer;
  }
  const page = answer as { items: ClientCard[] };
  const { query = {} } = input as {
    query?: LibraryQuery & { pinned?: boolean };
  };
  if (query.pinned) {
    return { ...page, items: pinnedWithEdits(page.items, edits, held) };
  }
  const items = page.items.map((card) => withEdits(card, edits));
  return {
    ...page,
    items:
      operationId === "listLibraryCards"
        ? items.filter((card) => cardMatchesSearchQuery(card, query))
        : items,
  };
};
