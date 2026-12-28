import { PIN_ERROR_CODES } from "@teak/shared/cards/pins";
import type { CardsSearchQueryArgs } from "./cardsSearchState";
import type { LibraryView } from "./libraryViews";
import { appErrorData } from "./serverErrors";

export function showsPinnedStrip({
  isAddingToFolder = false,
  isFolderView,
  queryArgs,
  view,
}: {
  isAddingToFolder?: boolean;
  isFolderView: boolean;
  queryArgs: CardsSearchQueryArgs;
  view: LibraryView;
}): boolean {
  return (
    view === "all" &&
    !isFolderView &&
    !isAddingToFolder &&
    !(
      queryArgs.searchQuery ||
      queryArgs.types?.length ||
      queryArgs.tag ||
      queryArgs.styleFilters?.length ||
      queryArgs.hueFilters?.length ||
      queryArgs.hexFilters?.length ||
      queryArgs.createdAtRange ||
      queryArgs.favoritesOnly ||
      queryArgs.showArchivedOnly ||
      queryArgs.showTrashOnly ||
      queryArgs.sort
    )
  );
}

export const gridCardsQueryArgs = <Args extends CardsSearchQueryArgs>(
  queryArgs: Args,
  pinnedStripShown: boolean
): Args & { excludePinned?: true } =>
  pinnedStripShown ? { ...queryArgs, excludePinned: true } : queryArgs;

export interface PinTarget {
  id: string;
  isPinned?: boolean;
}

export const isPinned = (card: Pick<PinTarget, "isPinned">): boolean =>
  card.isPinned === true;

export function withPinnedFirst<T extends PinTarget>(
  pinned: readonly T[],
  card: T
): T[] {
  return [
    { ...card, isPinned: true },
    ...pinned.filter((candidate) => candidate.id !== card.id),
  ];
}

export function inPinOrder<T extends PinTarget>(
  pinned: readonly T[],
  cardIds: readonly string[]
): T[] {
  const byId = new Map(pinned.map((card) => [card.id, card]));
  return cardIds.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
}

export function movedIds(
  ids: readonly string[],
  from: number,
  to: number
): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) {
    return next;
  }
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}

export function restoredPinOrder(
  current: readonly string[],
  before: readonly string[],
  restored: readonly string[]
): string[] {
  const earlier = new Set(before);
  const pinnedNow = new Set([...current, ...restored]);
  return [
    ...current.filter((id) => !earlier.has(id)),
    ...before.filter((id) => pinnedNow.has(id)),
  ];
}

export const isPinLimitError = (error: unknown): boolean =>
  appErrorData(error).code === PIN_ERROR_CODES.PIN_LIMIT_REACHED;
